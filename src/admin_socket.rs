use std::{future::Future, io, path::Path};

use axum::Router;

pub async fn serve(
    path: Option<&Path>,
    router: Router,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let Some(path) = path else { return Ok(()) };

    #[cfg(unix)]
    {
        let listener = bind(path).await?;
        axum::serve(listener, router)
            .with_graceful_shutdown(shutdown)
            .await
    }

    #[cfg(not(unix))]
    {
        let _ = (path, router, shutdown);
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "MUNIN_ADMIN_SOCKET requires Unix-domain sockets",
        ))
    }
}

#[cfg(unix)]
async fn bind(path: &Path) -> io::Result<tokio::net::UnixListener> {
    use std::{
        fs,
        os::unix::fs::{FileTypeExt, PermissionsExt},
    };

    use tokio::net::{UnixListener, UnixStream};

    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_socket() => match UnixStream::connect(path).await {
            Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {
                fs::remove_file(path)?
            }
            Err(error) => return Err(error),
            Ok(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::AddrInUse,
                    "an administrator socket is already listening",
                ));
            }
        },
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "administrator socket path is already in use",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o660))?;
    Ok(listener)
}
