use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use time::{Duration, OffsetDateTime, UtcOffset};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    pub schema_version: u16,
    pub event_id: Uuid,
    pub incident_id: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    pub occurred_at: OffsetDateTime,
    pub kind: Kind,
    pub source: Source,
    pub process: Process,
    pub build: Build,
    pub signal: Option<Signal>,
    pub frames: Vec<Frame>,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    ArktsCrash,
    NativeCrash,
    AppFreeze,
    GoPanic,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ArktsCrash => "arkts_crash",
            Self::NativeCrash => "native_crash",
            Self::AppFreeze => "app_freeze",
            Self::GoPanic => "go_panic",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Hiappevent,
    GoRuntime,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hiappevent => "hiappevent",
            Self::GoRuntime => "go_runtime",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Process {
    Ui,
    Vpn,
    Other,
}

impl Process {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ui => "ui",
            Self::Vpn => "vpn",
            Self::Other => "other",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Build {
    pub app_version: String,
    pub release_id: Option<String>,
    pub abi: Abi,
    pub os_api: u16,
}

#[derive(Deserialize, Serialize)]
pub enum Abi {
    #[serde(rename = "arm64-v8a")]
    Arm64V8a,
    #[serde(rename = "x86_64")]
    X86_64,
}

impl Abi {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Arm64V8a => "arm64-v8a",
            Self::X86_64 => "x86_64",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Signal {
    pub number: u8,
    pub code: i32,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Frame {
    Native {
        module: String,
        elf_build_id: Option<String>,
        relative_pc: String,
    },
    Arkts {
        module: String,
        line: u32,
        column: u32,
    },
    Go {
        function: String,
        file: Option<String>,
        line: Option<u32>,
    },
}

impl Report {
    pub fn normalize(&mut self, now: OffsetDateTime) -> Result<(), &'static str> {
        if self.schema_version != 1 {
            return Err("unsupported_schema_version");
        }
        if self.event_id.is_nil() || self.incident_id.is_some_and(|id| id.is_nil()) {
            return Err("invalid_id");
        }
        self.occurred_at = self.occurred_at.to_offset(UtcOffset::UTC);
        let skew = Duration::minutes(15);
        if self.occurred_at < now - Duration::days(7) - skew || self.occurred_at > now + skew {
            return Err("occurred_at_out_of_range");
        }
        let is_go = self.kind == Kind::GoPanic;
        if is_go != (self.source == Source::GoRuntime) || (is_go && self.process != Process::Vpn) {
            return Err("invalid_kind_source_process");
        }
        if let Some(signal) = &self.signal
            && (self.kind != Kind::NativeCrash || !(1..=64).contains(&signal.number))
        {
            return Err("invalid_signal");
        }
        if self.incident_id.is_some()
            && !(self.process == Process::Vpn
                && (is_go
                    || self
                        .signal
                        .as_ref()
                        .is_some_and(|signal| signal.number == 6)))
        {
            return Err("invalid_incident_id");
        }
        if self.build.app_version.len() > 48
            || semver::Version::parse(&self.build.app_version).is_err()
            || self
                .build
                .release_id
                .as_ref()
                .is_some_and(|id| !valid_release_id(id))
            || !(1..=255).contains(&self.build.os_api)
        {
            return Err("invalid_build");
        }
        if self.frames.len() > 64 {
            return Err("too_many_frames");
        }
        for frame in &mut self.frames {
            if is_go != matches!(frame, Frame::Go { .. }) {
                return Err("invalid_frame_kind");
            }
            frame.normalize()?;
        }
        Ok(())
    }

    pub fn digest(&self) -> serde_json::Result<[u8; 32]> {
        Ok(Sha256::digest(serde_json::to_vec(self)?).into())
    }

    pub fn fingerprint(&self) -> serde_json::Result<[u8; 32]> {
        let code = self
            .signal
            .as_ref()
            .map(|signal| (signal.number, signal.code));
        Ok(Sha256::digest(serde_json::to_vec(&(
            self.kind,
            self.process,
            self.build.app_version.as_str(),
            &self.build.release_id,
            &self.build.abi,
            code,
            &self.frames[..self.frames.len().min(3)],
        ))?)
        .into())
    }
}

impl Frame {
    fn normalize(&mut self) -> Result<(), &'static str> {
        match self {
            Self::Native {
                module,
                elf_build_id,
                relative_pc,
            } => {
                if !identifier(module, 128, b"._+-")
                    || (module.contains('.') && !is_library(module))
                {
                    return Err("invalid_native_module");
                }
                if let Some(id) = elf_build_id {
                    if !(8..=128).contains(&id.len())
                        || id.len() % 2 != 0
                        || !id.bytes().all(|b| b.is_ascii_hexdigit())
                    {
                        return Err("invalid_elf_build_id");
                    }
                    id.make_ascii_lowercase();
                }
                let digits = relative_pc
                    .strip_prefix("0x")
                    .or_else(|| relative_pc.strip_prefix("0X"))
                    .ok_or("invalid_relative_pc")?;
                if digits.is_empty()
                    || digits.len() > 16
                    || !digits.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("invalid_relative_pc");
                }
                let pc = u64::from_str_radix(digits, 16).map_err(|_| "invalid_relative_pc")?;
                *relative_pc = format!("0x{pc:x}");
            }
            Self::Arkts {
                module,
                line,
                column,
            } => {
                if !relative_path(module, b"/.@_|-")
                    || ![".ets", ".ts", ".js", ".abc"]
                        .iter()
                        .any(|suffix| module.ends_with(suffix))
                    || !(1..=1_000_000).contains(line)
                    || *column > 1_000_000
                {
                    return Err("invalid_arkts_frame");
                }
            }
            Self::Go {
                function,
                file,
                line,
            } => {
                if !valid_go_function(function)
                    || file
                        .as_ref()
                        .is_some_and(|path| !relative_path(path, b"/._-") || !path.ends_with(".go"))
                    || line.is_some_and(|line| !(1..=1_000_000).contains(&line))
                    || (line.is_some() && file.is_none())
                {
                    return Err("invalid_go_frame");
                }
            }
        }
        Ok(())
    }
}

fn is_library(module: &str) -> bool {
    module.ends_with(".so")
        || module.split_once(".so.").is_some_and(|(_, version)| {
            !version.is_empty()
                && version
                    .split('.')
                    .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        })
}

pub fn valid_release_id(value: &str) -> bool {
    identifier(value, 96, b"._-")
}

fn identifier(value: &str, max: usize, punctuation: &[u8]) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.bytes().any(|b| b.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || punctuation.contains(&b))
        && !value
            .split(|c: char| !c.is_ascii_digit() && c != '.')
            .any(|part| part.trim_matches('.').parse::<std::net::Ipv4Addr>().is_ok())
}

fn relative_path(value: &str, punctuation: &[u8]) -> bool {
    identifier(value, 240, punctuation)
        && value
            .split(['/', '|'])
            .all(|component| !matches!(component, "" | "." | ".."))
}

fn valid_go_function(function: &str) -> bool {
    if !relative_path(function, b"/._-()[]*") {
        return false;
    }
    match function.split_once('(') {
        None => !function.contains(')'),
        Some((prefix, rest)) => {
            prefix.ends_with('.')
                && !prefix.contains(')')
                && rest.split_once(").").is_some_and(|(receiver, method)| {
                    identifier(receiver, 128, b"._[]*") && identifier(method, 128, b"._[]")
                })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::valid_go_function;

    #[test]
    fn go_receiver_is_allowed_but_call_arguments_are_rejected() {
        assert!(valid_go_function(
            "github.com/metacubex/mihomo/tunnel.(*Tunnel).start"
        ));
        assert!(valid_go_function("runtime.gopanic"));
        assert!(!valid_go_function("runtime.gopanic(0x1234)"));
        assert!(!valid_go_function("net.192.0.2.3.(*Tunnel).start"));
    }
}
