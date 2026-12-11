use std::{
    borrow::Cow,
    collections::BTreeMap,
    io::{self, Read},
    path::{Path, PathBuf},
};

use anyhow::{Result, ensure};
use gimli::{DwarfSections, EndianSlice, RunTimeEndian};
use object::{Object, ObjectSection};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use super::{Kind, read_artifact};
use crate::report::Frame;

pub(super) const WIRE_LIMIT: u64 = 128 * 1024;

#[derive(Deserialize, Serialize)]
pub(super) struct Target {
    pub kind: Kind,
    pub sha256: String,
    pub frames: Vec<(usize, Frame)>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct ResolvedFrame {
    pub index: usize,
    pub name: Option<String>,
    pub file: String,
    pub line: u32,
    pub column: Option<u32>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Resolution {
    pub frames: Vec<ResolvedFrame>,
    pub retry: bool,
}

pub fn resolve_command(root: PathBuf) -> Result<()> {
    let mut input = Vec::new();
    io::stdin().take(WIRE_LIMIT + 1).read_to_end(&mut input)?;
    ensure!(
        input.len() as u64 <= WIRE_LIMIT,
        "symbol input is too large"
    );
    let targets: Vec<Target> = serde_json::from_slice(&input)?;
    ensure!(
        targets
            .iter()
            .map(|target| target.frames.len())
            .sum::<usize>()
            <= 64,
        "too many symbol frames"
    );
    let mut result = Resolution {
        frames: Vec::new(),
        retry: false,
    };
    for target in targets {
        let resolved =
            read_artifact(&root, target.kind, &target.sha256).and_then(|bytes| match target.kind {
                Kind::Native => native_frames(&bytes, &target.frames),
                Kind::Arkts => arkts_frames(&bytes, &target.frames),
            });
        match resolved {
            Ok(frames) => result.frames.extend(frames),
            Err(_) => result.retry = true,
        }
    }
    serde_json::to_writer(io::stdout().lock(), &result)?;
    Ok(())
}

fn native_frames(bytes: &[u8], frames: &[(usize, Frame)]) -> Result<Vec<ResolvedFrame>> {
    let elf = object::File::parse(bytes)?;
    let endian = if elf.is_little_endian() {
        RunTimeEndian::Little
    } else {
        RunTimeEndian::Big
    };
    let mut uncompressed = 0_u64;
    let sections = DwarfSections::load(|id| -> Result<Cow<'_, [u8]>> {
        let section = elf
            .section_by_name(id.name())
            .or_else(|| elf.section_by_name(&id.name().replace(".debug_", ".zdebug_")));
        let Some(section) = section else {
            return Ok(Cow::Borrowed(&[]));
        };
        let data = section.compressed_data()?;
        uncompressed = uncompressed.saturating_add(data.uncompressed_size);
        ensure!(
            uncompressed <= 512 * 1024 * 1024,
            "DWARF exceeds the memory budget"
        );
        Ok(data.decompress()?)
    })?;
    let context = addr2line::Context::from_dwarf(
        sections.borrow(|section| EndianSlice::new(section, endian)),
    )?;
    Ok(frames
        .iter()
        .filter_map(|(index, frame)| {
            let Frame::Native { relative_pc, .. } = frame else {
                return None;
            };
            let pc = u64::from_str_radix(relative_pc.strip_prefix("0x")?, 16).ok()?;
            let mut locations = context.find_frames(pc).skip_all_loads().ok()?;
            while let Some(frame) = locations.next().ok()? {
                let Some(location) = frame.location else {
                    continue;
                };
                let Some(file) = location.file.and_then(source_path) else {
                    continue;
                };
                let Some(line) = location.line.filter(|line| *line != 0) else {
                    continue;
                };
                let name = frame.function.and_then(|function| {
                    function.demangle().ok().and_then(|name| symbol_name(&name))
                });
                return Some(ResolvedFrame {
                    index: *index,
                    name,
                    file,
                    line,
                    column: location.column.filter(|col| *col != 0),
                });
            }
            None
        })
        .collect())
}

fn arkts_frames(bytes: &[u8], frames: &[(usize, Frame)]) -> Result<Vec<ResolvedFrame>> {
    let raw: BTreeMap<&str, &RawValue> = serde_json::from_slice(bytes)?;
    let mut maps = BTreeMap::new();
    Ok(frames
        .iter()
        .filter_map(|(index, frame)| {
            let Frame::Arkts {
                module,
                line,
                column,
            } = frame
            else {
                return None;
            };
            let value = raw.get(module.as_str())?;
            let map = maps
                .entry(module.as_str())
                .or_insert_with(|| sourcemap::SourceMap::from_slice(value.get().as_bytes()).ok())
                .as_ref()?;
            let generated_line = line.checked_sub(1)?;
            let token = map.lookup_token(generated_line, column.saturating_sub(1))?;
            if token.get_dst_line() != generated_line {
                return None;
            }
            Some(ResolvedFrame {
                index: *index,
                name: token.get_name().and_then(symbol_name),
                file: source_path(token.get_source()?)?,
                line: token.get_src_line().checked_add(1)?,
                column: token.get_src_col().checked_add(1),
            })
        })
        .collect())
}

fn source_path(path: &str) -> Option<String> {
    if path.contains("://") || path.contains('\\') {
        return None;
    }
    let path = if Path::new(path).is_absolute() {
        path.split_once("/src/").map_or_else(
            || path.rsplit('/').next().unwrap_or_default().to_owned(),
            |(_, tail)| format!("src/{tail}"),
        )
    } else {
        path.to_owned()
    };
    if path.split('/').any(|part| part == "..") {
        return None;
    }
    let path = path
        .split('/')
        .filter(|part| !matches!(*part, "" | "."))
        .collect::<Vec<_>>()
        .join("/");
    symbol_name(&path)
}

fn symbol_name(value: &str) -> Option<String> {
    (!value.is_empty() && value.len() <= 240 && !value.chars().any(char::is_control))
        .then(|| value.to_owned())
}
