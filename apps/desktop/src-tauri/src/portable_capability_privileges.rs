//! Owner-approved reversible pair on the dedicated proof process token only.
use super::*;
use windows_sys::Win32::Foundation::{GetLastError, SetLastError, ERROR_NOT_ALL_ASSIGNED, LUID};

trait PairApi {
    fn attributes(&mut self) -> Result<[u32; 2]>;
    fn set(&mut self, index: usize, attributes: u32) -> Result<()>;
}
struct PairGuard<A: PairApi> {
    api: A,
    prior: [u32; 2],
    armed: bool,
}
impl<A: PairApi> PairGuard<A> {
    fn enable(mut api: A) -> Result<Self> {
        // Missing privilege fails before mutation; snapshot exact prior attributes.
        let prior = api.attributes()?;
        let mut guard = Self {
            api,
            prior,
            armed: true,
        };
        let enabled = (|| {
            for (index, attributes) in prior.into_iter().enumerate() {
                guard.api.set(index, attributes | SE_PRIVILEGE_ENABLED)?;
            }
            let actual = guard.api.attributes()?;
            if actual != prior.map(|value| value | SE_PRIVILEGE_ENABLED) {
                return Err(Failure {
                    operation: "proof privilege enable verification",
                    native: 0,
                });
            }
            Ok(())
        })();
        if let Err(original) = enabled {
            if let Err(restore) = guard.restore() {
                return Err(restore);
            }
            return Err(original);
        }
        Ok(guard)
    }
    fn restore(&mut self) -> Result<()> {
        if !self.armed {
            return Ok(());
        }
        let mut failure = None;
        for (index, attributes) in self.prior.into_iter().enumerate() {
            if let Err(error) = self.api.set(index, attributes) {
                failure = Some(error);
            }
        }
        match self.api.attributes() {
            Ok(actual) if actual == self.prior && failure.is_none() => {
                self.armed = false;
                Ok(())
            }
            _ => Err(Failure {
                operation: "proof privilege restoration unproved",
                native: failure.map_or(0, |error| error.native),
            }),
        }
    }
    fn run<T>(&mut self, body: impl FnOnce() -> Result<T>) -> Result<T> {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(body));
        self.restore()?;
        match result {
            Ok(result) => result,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }
}
impl<A: PairApi> Drop for PairGuard<A> {
    fn drop(&mut self) {
        if let Err(error) = self.restore() {
            eprintln!(
                "CAPABILITY_PRIVILEGE_RESTORE_UNPROVED native={} cleanup=UNKNOWN",
                error.native
            );
        }
    }
}
struct ProcessPair {
    token: OwnedHandle,
    luids: [LUID; 2],
}
fn same_luid(a: &LUID, b: &LUID) -> bool {
    a.LowPart == b.LowPart && a.HighPart == b.HighPart
}
impl ProcessPair {
    fn open() -> Result<Self> {
        if !hosted_opt_in() || std::env::var_os("TUARI_CAPABILITY_PROBE").is_some() {
            return Err(Failure {
                operation: "privilege pair requires dedicated proof coordinator",
                native: 0,
            });
        }
        let mut token = std::ptr::null_mut();
        if unsafe {
            OpenProcessToken(
                GetCurrentProcess(),
                TOKEN_QUERY | TOKEN_ADJUST_PRIVILEGES,
                &mut token,
            )
        } == 0
        {
            return Err(failure("proof process privilege token"));
        }
        let token = unsafe { OwnedHandle::from_raw_handle(token) };
        let mut luids = [LUID::default(); 2];
        for (name, luid) in [SE_BACKUP_NAME, SE_RESTORE_NAME]
            .into_iter()
            .zip(luids.iter_mut())
        {
            if unsafe { LookupPrivilegeValueW(std::ptr::null(), name, luid) } == 0 {
                return Err(failure("approved privilege pair lookup"));
            }
        }
        Ok(Self { token, luids })
    }
}
impl PairApi for ProcessPair {
    fn attributes(&mut self) -> Result<[u32; 2]> {
        let mut size = 0;
        unsafe {
            GetTokenInformation(
                self.token.as_raw_handle(),
                TokenPrivileges,
                std::ptr::null_mut(),
                0,
                &mut size,
            )
        };
        if size == 0 || size > 65536 {
            return Err(failure("proof privilege snapshot size"));
        }
        let mut bytes = vec![0u64; (size as usize + 7) / 8];
        if unsafe {
            GetTokenInformation(
                self.token.as_raw_handle(),
                TokenPrivileges,
                bytes.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        } == 0
        {
            return Err(failure("proof privilege snapshot"));
        }
        let info = unsafe { &*bytes.as_ptr().cast::<TOKEN_PRIVILEGES>() };
        let offset = std::mem::offset_of!(TOKEN_PRIVILEGES, Privileges);
        if offset + info.PrivilegeCount as usize * std::mem::size_of::<LUID_AND_ATTRIBUTES>()
            > size as usize
        {
            return Err(Failure {
                operation: "proof privilege snapshot bounds",
                native: 0,
            });
        }
        let entries = unsafe {
            std::slice::from_raw_parts(info.Privileges.as_ptr(), info.PrivilegeCount as usize)
        };
        let mut result = [0; 2];
        for (index, luid) in self.luids.iter().enumerate() {
            let matches: Vec<_> = entries
                .iter()
                .filter(|entry| same_luid(&entry.Luid, luid))
                .collect();
            if matches.len() != 1 {
                return Err(Failure {
                    operation: "approved privilege not already present",
                    native: ERROR_NOT_ALL_ASSIGNED,
                });
            }
            result[index] = matches[0].Attributes;
        }
        Ok(result)
    }
    fn set(&mut self, index: usize, attributes: u32) -> Result<()> {
        let luid = *self.luids.get(index).ok_or(Failure {
            operation: "privilege pair index",
            native: 0,
        })?;
        let state = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: attributes,
            }],
        };
        unsafe { SetLastError(0) };
        let success = unsafe {
            AdjustTokenPrivileges(
                self.token.as_raw_handle(),
                0,
                &state,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        let status = unsafe { GetLastError() };
        if success == 0 || status != 0 {
            return Err(Failure {
                operation: if status == ERROR_NOT_ALL_ASSIGNED {
                    "approved privilege not assigned"
                } else {
                    "approved privilege pair adjustment"
                },
                native: status,
            });
        }
        Ok(())
    }
}
pub(super) fn with_profile_privileges<T>(body: impl FnOnce() -> Result<T>) -> Result<T> {
    let api = ProcessPair::open()?;
    let mut guard = PairGuard::enable(api)?;
    eprintln!("CAPABILITY_PRIVILEGE_PAIR enabled_count=2 process_only=true");
    let result = guard.run(body);
    if !guard.armed {
        eprintln!("CAPABILITY_PRIVILEGE_PAIR restored=true");
    } else {
        eprintln!("CAPABILITY_PRIVILEGE_RESTORE_UNPROVED native=0 cleanup=UNKNOWN");
    }
    result
}
pub(super) fn require_probe_privileges_disabled(token: &OwnedHandle) -> Result<()> {
    let mut luids = [LUID::default(); 2];
    for (name, luid) in [SE_BACKUP_NAME, SE_RESTORE_NAME]
        .into_iter()
        .zip(luids.iter_mut())
    {
        if unsafe { LookupPrivilegeValueW(std::ptr::null(), name, luid) } == 0 {
            return Err(failure("probe approved pair lookup"));
        }
    }
    // Ordinary tokens may legitimately lack these privileges entirely.
    let mut size = 0;
    unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenPrivileges,
            std::ptr::null_mut(),
            0,
            &mut size,
        )
    };
    if size == 0 || size > 65536 {
        return Err(failure("probe privilege buffer"));
    }
    let mut bytes = vec![0u64; (size as usize + 7) / 8];
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenPrivileges,
            bytes.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(failure("probe privilege query"));
    }
    let info = unsafe { &*bytes.as_ptr().cast::<TOKEN_PRIVILEGES>() };
    let offset = std::mem::offset_of!(TOKEN_PRIVILEGES, Privileges);
    if offset + info.PrivilegeCount as usize * std::mem::size_of::<LUID_AND_ATTRIBUTES>()
        > size as usize
    {
        return Err(Failure {
            operation: "probe privilege bounds",
            native: 0,
        });
    }
    for entry in unsafe {
        std::slice::from_raw_parts(info.Privileges.as_ptr(), info.PrivilegeCount as usize)
    } {
        if luids.iter().any(|luid| same_luid(luid, &entry.Luid))
            && entry.Attributes & SE_PRIVILEGE_ENABLED != 0
        {
            return Err(Failure {
                operation: "ordinary probe inherited enabled privileged pair",
                native: 0,
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fake {
        state: [u32; 2],
        missing: bool,
        fail_set: Option<usize>,
        restore_failure: bool,
        calls: usize,
    }
    impl PairApi for Fake {
        fn attributes(&mut self) -> Result<[u32; 2]> {
            if self.missing {
                Err(Failure {
                    operation: "missing",
                    native: ERROR_NOT_ALL_ASSIGNED,
                })
            } else {
                Ok(self.state)
            }
        }
        fn set(&mut self, index: usize, value: u32) -> Result<()> {
            self.calls += 1;
            if self.fail_set == Some(self.calls)
                || (self.restore_failure && value & SE_PRIVILEGE_ENABLED == 0)
            {
                return Err(Failure {
                    operation: "injected adjustment",
                    native: ERROR_NOT_ALL_ASSIGNED,
                });
            }
            self.state[index] = value;
            Ok(())
        }
    }
    fn fake(state: [u32; 2]) -> Fake {
        Fake {
            state,
            missing: false,
            fail_set: None,
            restore_failure: false,
            calls: 0,
        }
    }
    #[test]
    fn exact_prior_pair_restores_for_enabled_disabled_and_error_outcomes() {
        for prior in [[0, 0], [SE_PRIVILEGE_ENABLED, 0], [SE_PRIVILEGE_ENABLED; 2]] {
            let mut guard = PairGuard::enable(fake(prior)).unwrap();
            assert!(guard
                .api
                .state
                .iter()
                .all(|value| value & SE_PRIVILEGE_ENABLED != 0));
            let result: Result<()> = guard.run(|| {
                Err(Failure {
                    operation: "probe failed",
                    native: 101,
                })
            });
            assert_eq!(result.unwrap_err().native, 101);
            assert_eq!(guard.api.state, prior);
            assert!(!guard.armed);
        }
    }
    #[test]
    fn absent_pair_fails_before_set_and_partial_enable_rolls_back() {
        use std::cell::{Cell, RefCell};
        use std::rc::Rc;
        struct Observed {
            state: Rc<RefCell<[u32; 2]>>,
            calls: Rc<Cell<usize>>,
            missing: bool,
        }
        impl PairApi for Observed {
            fn attributes(&mut self) -> Result<[u32; 2]> {
                if self.missing {
                    return Err(Failure {
                        operation: "missing",
                        native: ERROR_NOT_ALL_ASSIGNED,
                    });
                }
                Ok(*self.state.borrow())
            }
            fn set(&mut self, index: usize, value: u32) -> Result<()> {
                self.calls.set(self.calls.get() + 1);
                if self.calls.get() == 2 {
                    return Err(Failure {
                        operation: "partial adjustment",
                        native: ERROR_NOT_ALL_ASSIGNED,
                    });
                }
                self.state.borrow_mut()[index] = value;
                Ok(())
            }
        }
        for missing in [true, false] {
            let state = Rc::new(RefCell::new([0, 0]));
            let calls = Rc::new(Cell::new(0));
            let api = Observed {
                state: state.clone(),
                calls: calls.clone(),
                missing,
            };
            assert!(PairGuard::enable(api).is_err());
            assert_eq!(
                *state.borrow(),
                [0, 0],
                "partial enable must roll back through the real guard boundary"
            );
            assert_eq!(calls.get(), if missing { 0 } else { 4 });
        }
    }
    #[test]
    fn panic_restores_before_resuming_and_success_restores_before_return() {
        let mut guard = PairGuard::enable(fake([0, 0])).unwrap();
        let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            guard.run::<()>(|| panic!("injected native proof unwind"))
        }));
        assert!(panic.is_err());
        assert_eq!(guard.api.state, [0, 0]);
        assert!(!guard.armed);
        let mut guard = PairGuard::enable(fake([0, 0])).unwrap();
        assert_eq!(guard.run(|| Ok(7)).unwrap(), 7);
        assert_eq!(guard.api.state, [0, 0]);
    }
    #[test]
    fn restoration_failure_overrides_success_and_keeps_guard_armed() {
        let mut guard = PairGuard::enable(fake([0, 0])).unwrap();
        guard.api.restore_failure = true;
        let result = guard.run(|| Ok(()));
        assert_eq!(
            result.unwrap_err().operation,
            "proof privilege restoration unproved"
        );
        assert!(guard.armed);
        guard.api.restore_failure = false;
        guard.restore().unwrap();
    }
}
