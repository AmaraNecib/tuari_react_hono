//! Test-only metadata channel. No paths, principals, raw masks or ACL payloads.
use super::*;
use std::cell::RefCell;

thread_local! {
    static ROWS: RefCell<Option<Vec<(usize, serde_json::Value)>>> = const { RefCell::new(None) };
}

pub(super) fn begin() {
    ROWS.with(|rows| *rows.borrow_mut() = Some(Vec::new()));
}

pub(super) fn record(path: &Path, value: serde_json::Value) {
    ROWS.with(|rows| {
        if let Some(rows) = rows.borrow_mut().as_mut() {
            if rows.len() < 32 {
                rows.push((path.components().count(), value));
            }
        }
    });
}

pub(super) fn finish(target: &Path) -> String {
    let depth = target.components().count();
    let rows = ROWS.with(|rows| rows.borrow_mut().take().unwrap_or_default());
    let rows: Vec<_> = rows
        .into_iter()
        .map(|(components, mut row)| {
            row["ancestorDepth"] = serde_json::json!(depth.checked_sub(components));
            row
        })
        .collect();
    let text = serde_json::json!({"observations": rows}).to_string();
    if text.len() > 16 * 1024 {
        "{\"diagnostic\":\"over-budget\"}".into()
    } else {
        text
    }
}

#[cfg(windows)]
pub(super) fn windows_rejected_ace(path: &Path, mask: u32, flags: u8, directory: bool) {
    // Called only after the existing grammar validated an ordinary allow ACE
    // on this exact open object's DACL and classified its SID as untrusted.
    let known = 0x0012_00a9 | 0xf000_0000 | 0x000d_0156;
    record(
        path,
        serde_json::json!({
            "platform":"windows", "aceKind":"ordinary-allow", "principal":"UNTRUSTED",
            "inheritOnly":u32::from(flags) & 8 != 0,
            "createChild":directory && mask & 6 != 0,
            "createFile":directory && mask & 2 != 0,
            "createDirectory":directory && mask & 4 != 0,
            "deleteChild":directory && mask & 0x40 != 0,
            "delete":mask & 0x10000 != 0,
            "writeContent":!directory && mask & 6 != 0,
            "writeMetadata":mask & 0x110 != 0,
            "writeDAC":mask & 0x40000 != 0,
            "writeOwner":mask & 0x80000 != 0,
            "genericWrite":mask & 0x40000000 != 0,
            "genericAll":mask & 0x10000000 != 0,
            "unknownBits":mask & !known != 0
        }),
    );
}

#[cfg(windows)]
#[test]
fn ordinary_create_file_is_not_misreported_as_delete_child() {
    begin();
    windows_rejected_ace(Path::new(r"C:\"), 2, 0, true);
    let text = finish(Path::new(r"C:\owned\data"));
    let data: serde_json::Value = serde_json::from_str(&text).unwrap();
    let row = &data["observations"][0];
    assert_eq!(row["createFile"], true);
    assert_eq!(row["deleteChild"], false);
    assert_eq!(row["unknownBits"], false);
    assert_eq!(row["ancestorDepth"], 2);
    assert!(!text.contains("owned"));
    begin();
    windows_rejected_ace(Path::new(r"C:\"), 0x40, 0, true);
    let data: serde_json::Value =
        serde_json::from_str(&finish(Path::new(r"C:\owned\data"))).unwrap();
    assert_eq!(data["observations"][0]["createChild"], false);
    assert_eq!(data["observations"][0]["deleteChild"], true);
    assert_eq!(data["observations"][0]["unknownBits"], false);
}

#[test]
fn metadata_output_has_a_fixed_row_and_byte_budget() {
    begin();
    for _ in 0..100 {
        record(
            Path::new("/"),
            serde_json::json!({"result":28,"errno":null}),
        );
    }
    let text = finish(Path::new("/owned/data"));
    assert!(text.len() <= 16 * 1024);
    let value: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(value["observations"].as_array().unwrap().len(), 32);
}
