mod admin_socket;
mod api;
mod config;
mod db;
mod report;
mod symbols;

use std::{env, time::Duration};

use anyhow::{Context, Result, bail};
use tokio::{net::TcpListener, sync::watch};
use tracing_subscriber::{filter::Targets, layer::SubscriberExt, util::SubscriberInitExt};

fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if let [group, operation, root] = args.as_slice()
        && group == "symbols"
        && operation == "resolve"
    {
        return symbols::resolve_command(root.into());
    }
    run(args)
}

#[tokio::main]
async fn run(args: Vec<std::ffi::OsString>) -> Result<()> {
    tracing_subscriber::registry()
        .with(
            Targets::new()
                .with_target("munin", tracing::Level::INFO)
                .with_target("tower_http", tracing::Level::INFO),
        )
        .with(tracing_subscriber::fmt::layer().with_target(false))
        .init();
    let args: Vec<_> = args
        .iter()
        .map(|arg| arg.to_str().context("command arguments must be UTF-8"))
        .collect::<Result<_>>()?;
    match args.as_slice() {
        ["migrate"] => db::migrate(config::database_options()?).await,
        [] | ["serve"] => serve().await,
        ["symbols", "register", project, kind, abi, key, sha256] => {
            symbols::register(project, kind, abi, key, sha256).await
        }
        _ => {
            bail!("usage: munin [serve|migrate|symbols register PROJECT KIND ABI BUILD_KEY SHA256]")
        }
    }
}

async fn serve() -> Result<()> {
    let config = config::ServeConfig::from_env()?;
    let database = config::database_options()?;
    let pool = db::pool(database.clone(), config.db_max_connections.get());
    let (shutdown, stopped) = watch::channel(false);
    let symbol_worker = async {
        if let Some(root) = config.symbol_dir {
            let symbol_pool = db::pool(database.options([("statement_timeout", "3s")]), 1);
            symbols::worker::run(symbol_pool, root, wait(stopped.clone())).await;
        }
        Ok(())
    };
    let public = TcpListener::bind(config.public_bind)
        .await
        .context("could not bind public listener")?;
    let internal = TcpListener::bind(config.internal_bind)
        .await
        .context("could not bind internal listener")?;
    tracing::info!(
        public = %public.local_addr()?,
        internal = %internal.local_addr()?,
        "Munin listening"
    );

    let admin = api::internal(pool.clone());
    let servers = async {
        tokio::try_join!(
            axum::serve(public, api::public(pool.clone()))
                .with_graceful_shutdown(wait(stopped.clone())),
            axum::serve(internal, admin.clone()).with_graceful_shutdown(wait(stopped.clone())),
            admin_socket::serve(config.admin_socket.as_deref(), admin, wait(stopped.clone())),
            symbol_worker,
        )
    };
    tokio::pin!(servers);

    tokio::select! {
        result = &mut servers => { result?; }
        result = shutdown_signal() => {
            result?;
            shutdown.send_replace(true);
            tokio::time::timeout(Duration::from_secs(10), &mut servers)
                .await
                .context("HTTP shutdown timed out")??;
        }
    }
    Ok(())
}

async fn wait(mut stopped: watch::Receiver<bool>) {
    let _ = stopped.wait_for(|stopped| *stopped).await;
}

async fn shutdown_signal() -> std::io::Result<()> {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        tokio::select! {
            result = tokio::signal::ctrl_c() => result,
            _ = terminate.recv() => Ok(()),
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await
}
