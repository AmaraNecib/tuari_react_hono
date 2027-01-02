//! First ordinary probe only. Diagnostic records never authorize acceptance.
use super::*;
const SLOT: usize = 64;
const LIMIT: usize = 7 * SLOT;
fn unknown() -> Failure {
    Failure {
        operation: "diagnostic status unknown",
        native: 0,
    }
}
fn record(slot: u8, stage: u8, nonce: &[u8], pid: u32, native: u32) -> Result<[u8; SLOT]> {
    if !(1..=7).contains(&slot)
        || stage > 6
        || nonce.len() != 32
        || !nonce.iter().all(u8::is_ascii_hexdigit)
        || pid == 0
        || (slot != 7 && (stage != slot || native != 0))
    {
        return Err(unknown());
    }
    let mut bytes = [0; SLOT];
    bytes[..4].copy_from_slice(b"TS01");
    bytes[4] = slot;
    bytes[5] = stage;
    bytes[6] = u8::from(slot == 7);
    bytes[8..12].copy_from_slice(&pid.to_le_bytes());
    bytes[12..16].copy_from_slice(&native.to_le_bytes());
    bytes[16..48].copy_from_slice(nonce);
    bytes[63] = 0xa5;
    Ok(bytes)
}
fn write_record(
    writer: &mut (impl Write + Seek),
    slot: u8,
    bytes: &[u8; SLOT],
) -> std::io::Result<()> {
    if !(1..=7).contains(&slot) || bytes[4] != slot {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid status slot",
        ));
    }
    writer.seek(SeekFrom::Start(u64::from(slot - 1) * SLOT as u64))?;
    writer.write_all(&bytes[..63])?;
    writer.write_all(&bytes[63..])
}
fn decode(bytes: &[u8], nonce: &[u8], pid: u32) -> Result<(u8, Option<u32>)> {
    if bytes.len() != LIMIT {
        return Err(unknown());
    }
    record(1, 1, nonce, pid, 0)?;
    let mut last = 0;
    let mut gap = false;
    let mut failed = None;
    for (index, data) in bytes.chunks_exact(SLOT).enumerate() {
        if data.iter().all(|byte| *byte == 0) {
            if index < 6 {
                gap = true;
            }
            continue;
        }
        let slot = (index + 1) as u8;
        let native = u32::from_le_bytes(data[12..16].try_into().map_err(|_| unknown())?);
        let expected = record(slot, data[5], nonce, pid, native)?;
        if data != expected || (index < 6 && gap) {
            return Err(unknown());
        }
        if slot == 7 {
            if data[5] != last {
                return Err(unknown());
            }
            failed = Some(native);
        } else {
            last = slot;
        }
    }
    Ok((last, failed))
}
pub(super) struct Observation {
    retained: Readiness,
}
impl Observation {
    pub(super) fn create(base: &Path, owner: PSID) -> Result<Self> {
        let retained = Readiness::create(base, owner)?;
        retained
            .file
            .as_ref()
            .ok_or_else(unknown)?
            .set_len(LIMIT as u64)
            .map_err(|_| unknown())?;
        Ok(Self { retained })
    }
    pub(super) fn environment(&self, values: &mut std::collections::BTreeMap<&str, String>) {
        values.insert("TUARI_PROBE_STATUS", "1".into());
        values.insert(
            "TUARI_PROBE_STATUS_PATH",
            self.retained.path.to_string_lossy().into_owned(),
        );
        values.insert("TUARI_PROBE_STATUS_NONCE", self.retained.nonce.clone());
    }
    pub(super) fn snapshot(&mut self, pid: u32) {
        let result = (|| -> Result<(u8, Option<u32>)> {
            let file = self.retained.file.as_mut().ok_or_else(unknown)?;
            file.seek(SeekFrom::Start(0)).map_err(|_| unknown())?;
            let mut bytes = Vec::new();
            file.take((LIMIT + 1) as u64)
                .read_to_end(&mut bytes)
                .map_err(|_| unknown())?;
            decode(&bytes, self.retained.nonce.as_bytes(), pid)
        })();
        // Even a valid record is only a last observed stage, never proof of exit/access.
        match result {
            Ok((stage, error)) => eprintln!("CAPABILITY_CHILD_STAGE status=UNKNOWN record_valid=true last_stage={} failure_present={} native={}", stage, error.is_some(), error.unwrap_or(0)),
            Err(_) => eprintln!("CAPABILITY_CHILD_STAGE status=UNKNOWN record_valid=false last_stage=0 failure_present=false native=0"),
        }
    }
}
pub(super) struct Writer {
    file: Option<std::fs::File>,
    nonce: Vec<u8>,
    pid: u32,
    last: u8,
}
impl Writer {
    pub(super) fn optional() -> Option<Self> {
        if std::env::var("TUARI_PROBE_STATUS").as_deref() != Ok("1") {
            return None;
        }
        let nonce = std::env::var("TUARI_PROBE_STATUS_NONCE")
            .unwrap_or_default()
            .into_bytes();
        let file = std::env::var_os("TUARI_PROBE_STATUS_PATH").and_then(|path| {
            std::fs::OpenOptions::new()
                .write(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)
                .ok()
        });
        Some(Self {
            file,
            nonce,
            pid: unsafe { GetCurrentProcessId() },
            last: 0,
        })
    }
    pub(super) fn mark(&mut self, stage: u8) {
        if stage != self.last + 1 || stage > 6 {
            self.file = None;
            return;
        }
        self.publish(stage, stage, 0);
    }
    pub(super) fn fail(&mut self, native: u32) {
        self.publish(7, self.last, native);
    }
    fn publish(&mut self, slot: u8, stage: u8, native: u32) {
        let result = (|| -> Result<()> {
            let bytes = record(slot, stage, &self.nonce, self.pid, native)?;
            let file = self.file.as_mut().ok_or_else(unknown)?;
            write_record(file, slot, &bytes).map_err(|_| unknown())?;
            Ok(())
        })();
        if result.is_err() {
            self.file = None;
            eprintln!("CAPABILITY_CHILD_STATUS_TRANSPORT status=UNKNOWN write_failed=true");
        } else if slot != 7 {
            self.last = stage;
        }
    }
}
pub(super) fn mark(writer: &mut Option<Writer>, stage: u8) {
    if let Some(writer) = writer {
        writer.mark(stage);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    const NONCE: &[u8] = b"0123456789abcdef0123456789abcdef";
    #[test]
    fn actual_record_writer_and_parser_reject_partial_stale_wrong_and_excess_data() {
        let mut writer = std::io::Cursor::new(vec![0; LIMIT]);
        assert_eq!(decode(writer.get_ref(), NONCE, 99).unwrap(), (0, None));
        for stage in 1..=6 {
            let bytes = record(stage, stage, NONCE, 99, 0).unwrap();
            write_record(&mut writer, stage, &bytes).unwrap();
        }
        assert_eq!(decode(writer.get_ref(), NONCE, 99).unwrap(), (6, None));
        assert!(decode(writer.get_ref(), NONCE, 98).is_err());
        assert!(decode(writer.get_ref(), b"ffffffffffffffffffffffffffffffff", 99).is_err());
        let original = writer.get_ref().clone();
        for (offset, value) in [(63, 0), (4, 2), (5, 0), (7, 1), (48, 1)] {
            let mut bytes = original.clone();
            bytes[offset] = value;
            assert!(decode(&bytes, NONCE, 99).is_err());
        }
        assert!(decode(&original[..LIMIT - 1], NONCE, 99).is_err());
        let mut excess = original.clone();
        excess.push(0);
        assert!(decode(&excess, NONCE, 99).is_err());
        let mut gap = original.clone();
        gap[..SLOT].fill(0);
        assert!(decode(&gap, NONCE, 99).is_err());
        let failure = record(7, 6, NONCE, 99, 87).unwrap();
        write_record(&mut writer, 7, &failure).unwrap();
        assert_eq!(decode(writer.get_ref(), NONCE, 99).unwrap(), (6, Some(87)));
        let before = writer.get_ref().clone();
        assert!(write_record(&mut writer, 0, &failure).is_err());
        assert!(write_record(&mut writer, 8, &failure).is_err());
        assert_eq!(writer.get_ref(), &before);
        assert!(record(1, 1, b"bad", 99, 0).is_err());
        assert!(record(1, 1, NONCE, 0, 0).is_err());
        assert!(record(1, 2, NONCE, 99, 0).is_err());
        assert!(record(1, 1, NONCE, 99, 5).is_err());
    }
}
