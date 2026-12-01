use std::fs::{create_dir_all, OpenOptions};
use std::path::{Path, PathBuf};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Preparation {
    Existing,
    CreatedEmpty,
    Cancelled,
}

pub(crate) fn resolve_legacy_root(
    known_root: Option<PathBuf>,
    legacy_project_dir: &Path,
) -> Result<PathBuf, String> {
    if let Some(root) = known_root {
        return Ok(root);
    }
    legacy_project_dir
        .parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .ok_or_else(|| {
            "Cannot resolve the legacy workspace root; no new workspace was created.".to_string()
        })
}

pub(crate) fn require_existing_database(current_root: &Path) -> Result<(), String> {
    let database_path = current_root.join("projects/default/tuari.sqlite");
    if database_path.is_file() {
        Ok(())
    } else {
        Err(format!(
            "The portable workspace is missing its database at {}. Existing workspace contents were left unchanged.",
            database_path.display()
        ))
    }
}

/// Selects this portable installation's workspace without importing another
/// directory's database. A fresh workspace is created only after an explicit
/// choice when legacy data exists.
pub(crate) fn prepare_portable_workspace(
    current_root: &Path,
    legacy_root: &Path,
    choose_fresh: impl FnOnce() -> bool,
) -> Result<Preparation, String> {
    if current_root.exists() {
        return Ok(Preparation::Existing);
    }

    let has_legacy_data = ["tuari.sqlite", "auth.sqlite", "app.sqlite"]
        .iter()
        .map(|name| legacy_root.join("projects/default").join(name))
        .any(|path| path.is_file());

    if has_legacy_data && !choose_fresh() {
        return Ok(Preparation::Cancelled);
    }

    let database_path = current_root.join("projects/default/tuari.sqlite");
    let project_dir = database_path
        .parent()
        .ok_or_else(|| "Invalid portable workspace path".to_string())?;
    create_dir_all(project_dir)
        .map_err(|error| format!("Failed to create the portable workspace directory: {error}"))?;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&database_path)
        .map_err(|error| {
            format!("Failed to create an empty portable workspace database: {error}")
        })?;

    Ok(Preparation::CreatedEmpty)
}

#[cfg(test)]
mod tests {
    use super::{
        prepare_portable_workspace, require_existing_database, resolve_legacy_root, Preparation,
    };
    use std::fs::{create_dir_all, read, write};
    use std::path::Path;

    fn roots(label: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "tuari-portable-workspace-{}-{}-{}",
            label,
            std::process::id(),
            rand::random::<u64>()
        ));
        (root.join("data"), root.join("legacy"))
    }

    fn legacy_db(legacy: &Path) -> std::path::PathBuf {
        let path = legacy.join("projects/default/tuari.sqlite");
        create_dir_all(path.parent().unwrap()).unwrap();
        write(&path, b"legacy schema without exact_money_schema").unwrap();
        path
    }

    #[test]
    fn documents_legacy_fallback_requires_choice_before_creating_portable_data() {
        let (current, legacy) = roots("documents-fallback");
        let legacy_db = legacy_db(&legacy);
        let project_dir = legacy.join("projects/default");
        let selected = resolve_legacy_root(None, &project_dir).unwrap();
        assert_eq!(selected, legacy);
        let mut prompted = false;
        let result = prepare_portable_workspace(&current, &selected, || {
            prompted = true;
            false
        });
        assert_eq!(result.unwrap(), Preparation::Cancelled);
        assert!(prompted);
        assert!(!current.exists());
        assert_eq!(
            read(legacy_db).unwrap(),
            b"legacy schema without exact_money_schema"
        );
        std::fs::remove_dir_all(legacy.parent().unwrap()).unwrap();
    }

    #[test]
    fn populated_portable_destination_wins_without_consulting_legacy_choice() {
        let (current, legacy) = roots("existing");
        let current_db = current.join("projects/default/tuari.sqlite");
        create_dir_all(current_db.parent().unwrap()).unwrap();
        write(&current_db, b"existing supported workspace").unwrap();
        let legacy_db = legacy_db(&legacy);
        let result = prepare_portable_workspace(&current, &legacy, || panic!("must not prompt"));
        assert_eq!(result.unwrap(), Preparation::Existing);
        assert_eq!(read(&current_db).unwrap(), b"existing supported workspace");
        assert!(!current.join("projects/default/auth.sqlite").exists());
        assert_eq!(
            read(&legacy_db).unwrap(),
            b"legacy schema without exact_money_schema"
        );
        std::fs::remove_dir_all(current.parent().unwrap()).unwrap();
    }

    #[test]
    fn existing_workspace_without_database_fails_without_importing_legacy_data() {
        let (current, legacy) = roots("missing-db");
        create_dir_all(&current).unwrap();
        let legacy_db = legacy_db(&legacy);
        assert!(require_existing_database(&current).is_err());
        assert!(!current.join("projects/default/tuari.sqlite").exists());
        assert_eq!(
            read(&legacy_db).unwrap(),
            b"legacy schema without exact_money_schema"
        );
        std::fs::remove_dir_all(current.parent().unwrap()).unwrap();
    }

    #[test]
    fn legacy_data_cancel_has_no_portable_filesystem_effects() {
        let (current, legacy) = roots("cancel");
        let legacy_db = legacy_db(&legacy);
        let result = prepare_portable_workspace(&current, &legacy, || false);
        assert_eq!(result.unwrap(), Preparation::Cancelled);
        assert!(!current.exists());
        assert_eq!(
            read(&legacy_db).unwrap(),
            b"legacy schema without exact_money_schema"
        );
        std::fs::remove_dir_all(legacy.parent().unwrap()).unwrap();
    }

    #[test]
    fn explicit_fresh_choice_creates_empty_workspace_and_leaves_legacy_untouched() {
        let (current, legacy) = roots("fresh");
        let legacy_db = legacy_db(&legacy);
        let result = prepare_portable_workspace(&current, &legacy, || true);
        assert_eq!(result.unwrap(), Preparation::CreatedEmpty);
        assert!(current.is_dir());
        let current_db = current.join("projects/default/tuari.sqlite");
        assert!(current_db.is_file());
        assert_eq!(read(&current_db).unwrap(), b"");
        assert_eq!(
            read(&legacy_db).unwrap(),
            b"legacy schema without exact_money_schema"
        );
        std::fs::remove_dir_all(current.parent().unwrap()).unwrap();
    }

    #[test]
    fn fresh_destination_without_legacy_data_is_created_without_prompt() {
        let (current, legacy) = roots("no-legacy");
        let result = prepare_portable_workspace(&current, &legacy, || panic!("must not prompt"));
        assert_eq!(result.unwrap(), Preparation::CreatedEmpty);
        assert!(current.join("projects/default/tuari.sqlite").is_file());
        std::fs::remove_dir_all(current.parent().unwrap()).unwrap();
    }
}
