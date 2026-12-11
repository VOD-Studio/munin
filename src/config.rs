use std::{env, net::SocketAddr, num::NonZeroU32, path::PathBuf, str::FromStr};

use anyhow::{Context, Result, anyhow};
use sqlx::postgres::PgConnectOptions;

pub struct ServeConfig {
    pub public_bind: SocketAddr,
    pub internal_bind: SocketAddr,
    pub admin_socket: Option<PathBuf>,
    pub symbol_dir: Option<PathBuf>,
    pub db_max_connections: NonZeroU32,
}

impl ServeConfig {
    pub fn from_env() -> Result<Self> {
        Ok(Self {
            public_bind: read("MUNIN_PUBLIC_BIND", "127.0.0.1:8080")?,
            internal_bind: read("MUNIN_INTERNAL_BIND", "127.0.0.1:8081")?,
            admin_socket: env::var_os("MUNIN_ADMIN_SOCKET")
                .filter(|path| !path.is_empty())
                .map(PathBuf::from),
            symbol_dir: env::var_os("MUNIN_SYMBOL_DIR")
                .filter(|path| !path.is_empty())
                .map(PathBuf::from),
            db_max_connections: read("MUNIN_DB_MAX_CONNECTIONS", "8")?,
        })
    }
}

pub fn database_options() -> Result<PgConnectOptions> {
    let url = env::var("DATABASE_URL").context("DATABASE_URL must be set")?;
    url.parse().map_err(|_| anyhow!("DATABASE_URL is invalid"))
}

fn read<T: FromStr>(name: &str, default: &str) -> Result<T> {
    let value = match env::var(name) {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => default.to_owned(),
        Err(error) => return Err(error).with_context(|| format!("could not read {name}")),
    };
    value.parse().map_err(|_| anyhow!("{name} is invalid"))
}
