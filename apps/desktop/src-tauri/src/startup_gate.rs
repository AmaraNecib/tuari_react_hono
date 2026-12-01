use std::sync::{Arc, Condvar, Mutex};

type StartupResult = Option<Result<(), String>>;

/// Keeps frontend bootstrap behind workspace choice and API readiness while
/// the main thread remains available for native dialog callbacks.
#[derive(Clone, Default)]
pub(crate) struct StartupGate {
    shared: Arc<(Mutex<StartupResult>, Condvar)>,
}

impl StartupGate {
    pub(crate) fn complete(&self, result: Result<(), String>) -> Result<(), String> {
        let (state, changed) = &*self.shared;
        *state.lock().map_err(|error| error.to_string())? = Some(result);
        changed.notify_all();
        Ok(())
    }

    pub(crate) fn wait(&self) -> Result<(), String> {
        let (state, changed) = &*self.shared;
        let state = state.lock().map_err(|error| error.to_string())?;
        let state = changed
            .wait_while(state, |result| result.is_none())
            .map_err(|error| error.to_string())?;
        state
            .as_ref()
            .cloned()
            .unwrap_or_else(|| Err("Startup did not finish".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::StartupGate;
    use std::sync::mpsc;
    use std::thread;

    #[test]
    fn frontend_bootstrap_waits_for_successful_api_startup() {
        let gate = StartupGate::default();
        let waiter = gate.clone();
        let (started, received) = mpsc::channel();
        let (finished, result) = mpsc::channel();
        let thread = thread::spawn(move || {
            started.send(()).unwrap();
            finished.send(waiter.wait()).unwrap();
        });
        received.recv().unwrap();
        assert_eq!(
            result.recv_timeout(std::time::Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout),
            "frontend configuration must remain pending until API readiness"
        );
        gate.complete(Ok(())).unwrap();
        assert_eq!(
            result
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap(),
            Ok(())
        );
        thread.join().unwrap();
    }

    #[test]
    fn failed_startup_is_returned_to_all_frontend_waiters() {
        let gate = StartupGate::default();
        gate.complete(Err("Existing workspace requires approved migration".into()))
            .unwrap();
        assert_eq!(
            gate.wait(),
            Err("Existing workspace requires approved migration".into())
        );
        assert_eq!(
            gate.clone().wait(),
            Err("Existing workspace requires approved migration".into())
        );
    }
}
