//! Test-only arrival observation. No readiness or shutdown authority.
const LIMIT: usize = 512;
const PHASES: [(&[u8], &str); 8] = [
    (b"TUARI_SHUTDOWN_FIXTURE_BOOT ", "BOOT"),
    (b"TUARI_SHUTDOWN_FIXTURE_HTTP_LISTENED", "HTTP_LISTENED"),
    (b"TUARI_SHUTDOWN_FIXTURE_WORKER_CREATED ", "WORKER_CREATED"),
    (b"TUARI_SHUTDOWN_FIXTURE_WORKER_ONLINE ", "WORKER_ONLINE"),
    (
        b"TUARI_SHUTDOWN_FIXTURE_WORKER_MESSAGE_LIVE ",
        "WORKER_MESSAGE_LIVE",
    ),
    (b"TUARI_SHUTDOWN_FIXTURE_WORKER_LIVE", "WORKER_LIVE"),
    (b"TUARI_SHUTDOWN_FIXTURE_WORKER_ERROR ", "WORKER_ERROR"),
    (b"TUARI_SHUTDOWN_FIXTURE_WORKER_EXIT ", "WORKER_EXIT"),
];
#[derive(Default)]
pub(super) struct Observer {
    line: Vec<u8>,
    overflow: bool,
    seen: u8,
}
impl Observer {
    pub(super) fn feed(
        &mut self,
        bytes: &[u8],
        elapsed: u128,
        mut emit: impl FnMut(&'static str, u128),
    ) {
        for byte in bytes {
            if *byte == b'\n' {
                if !self.overflow {
                    for (index, (prefix, name)) in PHASES.iter().enumerate() {
                        let matches = if prefix.last() == Some(&b' ') {
                            self.line.starts_with(prefix)
                        } else {
                            self.line.as_slice() == *prefix
                        };
                        if matches && self.seen & (1 << index) == 0 {
                            self.seen |= 1 << index;
                            emit(name, elapsed);
                            break;
                        }
                    }
                }
                self.line.clear();
                self.overflow = false;
            } else if self.line.len() < LIMIT && !self.overflow {
                self.line.push(*byte);
            } else {
                self.line.clear();
                self.overflow = true;
            }
        }
    }
}
pub(super) fn snapshot(
    receiver: &std::sync::mpsc::Receiver<(&'static str, u128)>,
    spawn: u128,
    ready: Option<u128>,
) {
    // No explicit stderr lock or panic-on-write print macro across child ownership.
    // OS writes can still block; this is best effort, not a hard I/O time bound.
    snapshot_to(&mut std::io::stderr(), receiver, spawn, ready);
}
fn snapshot_to(
    writer: &mut impl std::io::Write,
    receiver: &std::sync::mpsc::Receiver<(&'static str, u128)>,
    spawn: u128,
    ready: Option<u128>,
) {
    let _ = writeln!(
        writer,
        "TUARI_NORMAL_INIT_ARRIVAL phase=SPAWN_RETURN elapsed_ms={spawn}"
    );
    for (phase, elapsed) in receiver.try_iter().take(PHASES.len()) {
        let _ = writeln!(
            writer,
            "TUARI_NORMAL_INIT_ARRIVAL phase={phase} elapsed_ms={elapsed}"
        );
    }
    if let Some(elapsed) = ready {
        let _ = writeln!(
            writer,
            "TUARI_NORMAL_INIT_ARRIVAL phase=READY elapsed_ms={elapsed}"
        );
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn broken_diagnostic_sink_does_not_unwind_or_bypass_next_owned_cleanup() {
        struct Broken;
        impl std::io::Write for Broken {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::Error::from(std::io::ErrorKind::BrokenPipe))
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (sender, receiver) = std::sync::mpsc::sync_channel(8);
        sender.try_send(("BOOT", 10)).unwrap();
        sender.try_send(("WORKER_LIVE", 20)).unwrap();
        let mut cleanup_reached = false;
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            snapshot_to(&mut Broken, &receiver, 1, Some(25));
            // The caller's next ownership/cleanup step must remain reachable.
            cleanup_reached = true;
        }));
        assert!(result.is_ok());
        assert!(cleanup_reached);
        assert!(receiver.try_recv().is_err());
        let (sender, receiver) = std::sync::mpsc::sync_channel(8);
        sender.try_send(("WORKER_ERROR", 30)).unwrap();
        snapshot_to(&mut Broken, &receiver, 1, None);
        let original = "original initialization failure";
        let result = std::panic::catch_unwind(|| panic!("{}", original));
        assert_eq!(
            result
                .unwrap_err()
                .downcast_ref::<String>()
                .map(String::as_str),
            Some(original)
        );
    }
    #[test]
    fn actual_parser_bounds_split_duplicate_unknown_and_oversized_phase_lines() {
        let mut parser = Observer::default();
        let mut records = Vec::new();
        parser.feed(b"TUARI_SHUTDOWN_FIX", 10, |p, t| records.push((p, t)));
        assert!(records.is_empty());
        parser.feed(b"TURE_BOOT node=synthetic\n", 20, |p, t| {
            records.push((p, t))
        });
        assert_eq!(records, [("BOOT", 20)]);
        parser.feed(
            b"TUARI_SHUTDOWN_FIXTURE_BOOT repeated\nunknown secret\n",
            30,
            |p, t| records.push((p, t)),
        );
        assert_eq!(records.len(), 1);
        let mut oversized = b"TUARI_SHUTDOWN_FIXTURE_WORKER_ERROR ".to_vec();
        oversized.extend(vec![b'x'; 1024]);
        oversized.push(b'\n');
        parser.feed(&oversized, 40, |p, t| records.push((p, t)));
        assert_eq!(records.len(), 1);
        assert!(parser.line.len() <= LIMIT);
        for (prefix, _) in PHASES {
            let mut line = prefix.to_vec();
            line.push(b'\n');
            parser.feed(&line, 50, |p, t| records.push((p, t)));
        }
        assert_eq!(records.len(), 8);
        assert!(parser.line.is_empty());
        assert!(records
            .iter()
            .all(|(phase, _)| PHASES.iter().any(|(_, allowed)| phase == allowed)));
    }
}
