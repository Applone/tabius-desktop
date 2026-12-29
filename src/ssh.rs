use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub fn program(name: &str) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        // Git Bash prepends its MSYS tools to PATH. Those tools interpret native
        // Windows paths differently, so use the required Windows OpenSSH Client.
        let root = std::env::var_os("SystemRoot").ok_or("SystemRoot is not set.")?;
        let program = PathBuf::from(root)
            .join("System32")
            .join("OpenSSH")
            .join(format!("{name}.exe"));
        if !program.is_file() {
            return Err(format!(
                "Windows OpenSSH Client is required: {} was not found. Enable the OpenSSH Client optional feature.",
                program.display()
            ));
        }
        Ok(program)
    }
    #[cfg(not(windows))]
    {
        Ok(PathBuf::from(name))
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    pub address: String,
    pub port: u16,
    pub username: String,
    pub key_id: String,
    pub agent_forwarding: bool,
    pub startup: String,
    pub jump: String,
    pub proxy: String,
    pub env: String,
    pub utf8: bool,
    pub mosh: bool,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub emulator: String,
    pub post_quantum: bool,
    #[serde(rename = "detectOS")]
    pub detect_os: bool,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Forward {
    pub kind: String,
    pub bind_address: String,
    pub bind_port: u16,
    pub destination: String,
    pub destination_port: u16,
}

pub struct ExitInput {
    line: Option<String>,
    requested_at: Option<Instant>,
}

impl Default for ExitInput {
    fn default() -> Self {
        Self {
            line: Some(String::new()),
            requested_at: None,
        }
    }
}

impl ExitInput {
    pub fn record(&mut self, data: &str, now: Instant) {
        self.requested_at = None;
        if data == "\x04" {
            self.requested_at = Some(now);
            return;
        }
        let data = data
            .strip_prefix("\x1b[200~")
            .and_then(|paste| paste.strip_suffix("\x1b[201~"))
            .unwrap_or(data);
        for byte in data.bytes() {
            self.requested_at = None;
            match byte {
                b'\r' | b'\n' => {
                    if let Some(line) = &self.line {
                        let mut words = line.split_ascii_whitespace();
                        let is_exit = match (words.next(), words.next(), words.next()) {
                            (Some("exit" | "logout"), None, None) => true,
                            (Some("exit" | "logout"), Some(code), None) => {
                                code.parse::<i64>().is_ok()
                            }
                            _ => false,
                        };
                        if is_exit {
                            self.requested_at = Some(now);
                        }
                    }
                    self.line = Some(String::new());
                }
                b'\x03' | b'\x15' => self.line = Some(String::new()),
                b'\x08' | b'\x7f' => {
                    if let Some(line) = &mut self.line {
                        line.pop();
                    }
                }
                b' '..=b'~' | b'\t' => {
                    if let Some(line) = &mut self.line {
                        if line.len() < 32 {
                            line.push(char::from(byte));
                        } else {
                            self.line = None;
                        }
                    }
                }
                _ => self.line = None,
            }
        }
    }

    pub fn confirms_exit(&self, status: &portable_pty::ExitStatus, now: Instant) -> bool {
        // EOF can be consumed by a command or nested shell. Only associate a
        // recent request with an exit, and keep SSH transport errors visible.
        status.signal().is_none()
            && status.exit_code() < 255
            && self
                .requested_at
                .is_some_and(|time| now.saturating_duration_since(time) <= Duration::from_secs(5))
    }
}

pub fn address(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 253
        || value.starts_with('-')
        || !value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b":._-".contains(&c))
    {
        return Err("Enter a valid hostname or IP address.".into());
    }
    Ok(())
}
pub fn valid_id(value: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(value)
        .map(|_| ())
        .map_err(|_| "Invalid identifier.".into())
}
fn jump(value: &str) -> Result<(), String> {
    for hop in value.split(',') {
        if hop.is_empty()
            || hop.starts_with('-')
            || !hop
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-:@[]".contains(&c))
        {
            return Err("Jump hosts must use [user@]hostname[:port].".into());
        }
    }
    Ok(())
}
fn endpoint(value: &str) -> String {
    if value.contains(':') {
        format!("[{value}]")
    } else {
        value.into()
    }
}
fn hop_endpoint(host: &serde_json::Value, hostname: &str) -> String {
    use crate::workspace::text;
    let user = text(&host["username"]);
    let login = if user.is_empty() {
        String::new()
    } else {
        format!("{user}@")
    };
    format!("{login}{}:{}", endpoint(hostname), host["port"])
}

// Keep the route format in sync with hostChain in frontend/model.ts.
fn saved_route(host: &serde_json::Value) -> String {
    use crate::workspace::text;
    let target = hop_endpoint(host, text(&host["address"]));
    [text(&host["proxy"]), text(&host["jump"]), &target]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(",")
}

// ProxyJump starts separate SSH clients. Give each managed hop a unique
// alias so even two accounts on the same server get only their own key.
pub fn configure_jumps(
    host: &mut Host,
    saved: &[serde_json::Value],
    directory: &Path,
) -> Result<(String, Vec<String>), String> {
    use crate::workspace::text;
    let mut config = String::new();
    let mut keys = Vec::new();
    let mut route = host.jump.split(',').map(str::to_owned).collect::<Vec<_>>();
    let mut chain = host.jump.as_str();
    if !chain.is_empty() {
        jump(chain)?;
    }
    for entry in route.iter_mut().rev() {
        if chain.is_empty() {
            break;
        }
        let mut matches = saved.iter().filter(|h| saved_route(h) == chain);
        let Some(hop) = matches.next() else { break };
        let key = text(&hop["keyId"]);
        if matches.any(|other| text(&other["keyId"]) != key) {
            return Err(format!(
                "Multiple saved hosts use different keys for {chain}. Resolve the duplicate SSH route."
            ));
        }
        if !key.is_empty() {
            valid_id(key)?;
            let hostname = text(&hop["address"]);
            address(hostname)?;
            let alias = format!("tabius-{}", uuid::Uuid::new_v4());
            let identity = directory
                .join("keys")
                .join(key)
                .to_string_lossy()
                .replace('\\', "/")
                .replace('%', "%%");
            if identity.contains(['"', '\n', '\r']) || identity.contains("${") {
                return Err("Unsupported SSH identity path.".into());
            }
            config.push_str(&format!("Host {alias}\n  HostName {hostname}\n  IdentityFile \"{identity}\"\n  IdentitiesOnly yes\n"));
            *entry = hop_endpoint(hop, &alias);
            keys.push(key.to_owned());
        }
        chain = text(&hop["jump"]);
    }
    host.jump = route.join(",");
    Ok((config, keys))
}

pub fn args(
    host: &Host,
    settings: &Settings,
    forward: Option<&Forward>,
    data: &Path,
) -> Result<Vec<String>, String> {
    address(&host.address)?;
    if host.port == 0 {
        return Err("Port must be between 1 and 65535.".into());
    }
    if !host.username.is_empty()
        && (host.username.starts_with('-')
            || !host
                .username
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
    {
        return Err("Invalid SSH username.".into());
    }
    if !["xterm-256color", "xterm", "linux", "vt100"].contains(&settings.emulator.as_str()) {
        return Err("Invalid terminal type.".into());
    }
    let mut args: Vec<String> = vec![
        "-F".into(),
        data.join("ssh_config").to_string_lossy().into_owned(),
        "-p".into(),
        host.port.to_string(),
    ];
    for option in [
        "UserKnownHostsFile=none".into(),
        "GlobalKnownHostsFile=none".into(),
        "StrictHostKeyChecking=yes".into(),
        "HashKnownHosts=no".into(),
        "ServerAliveInterval=15".into(),
        "ServerAliveCountMax=3".into(),
        "ConnectTimeout=15".into(),
        "PermitLocalCommand=no".into(),
    ] {
        args.extend(["-o".into(), option]);
    }
    if host.agent_forwarding {
        args.push("-A".into());
    } else {
        args.push("-a".into());
    }
    if !settings.post_quantum {
        args.extend(["-o".into(), "KexAlgorithms=-mlkem*,sntrup*".into()]);
    }
    if !host.username.is_empty() {
        args.extend(["-l".into(), host.username.clone()]);
    }
    if !host.key_id.is_empty() {
        valid_id(&host.key_id)?;
        let path = data.join("keys").join(&host.key_id);
        if !path.is_file() {
            return Err("The selected private key is missing.".into());
        }
        args.extend([
            "-i".into(),
            path.to_string_lossy().into(),
            "-o".into(),
            "IdentitiesOnly=yes".into(),
        ]);
    }
    let hops: Vec<&str> = [host.proxy.as_str(), host.jump.as_str()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    if !hops.is_empty() {
        let hops = hops.join(",");
        jump(&hops)?;
        args.extend(["-J".into(), hops]);
    }
    for line in host.env.lines().filter(|s| !s.trim().is_empty()) {
        let (name, value) = line
            .split_once('=')
            .ok_or("Use NAME=value for environment variables.")?;
        if name.is_empty()
            || name.as_bytes()[0].is_ascii_digit()
            || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            || value
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || c == '"' || c == '\'')
        {
            return Err("Environment names must be identifiers and values must have no whitespace, quotes, or control characters.".into());
        }
        args.extend(["-o".into(), format!("SetEnv={name}={value}")]);
    }
    if host.utf8 {
        args.extend(["-o".into(), "SetEnv=LANG=C.UTF-8".into()]);
    }
    if let Some(rule) = forward {
        if !["127.0.0.1", "::1"].contains(&rule.bind_address.as_str()) || rule.bind_port == 0 {
            return Err("Use a loopback bind address and nonzero port.".into());
        }
        let bind = format!("{}:{}", endpoint(&rule.bind_address), rule.bind_port);
        let specification = if rule.kind == "dynamic" {
            bind
        } else {
            address(&rule.destination)?;
            if rule.destination_port == 0 {
                return Err("Invalid destination port.".into());
            }
            format!(
                "{bind}:{}:{}",
                endpoint(&rule.destination),
                rule.destination_port
            )
        };
        let flag = match rule.kind.as_str() {
            "local" => "-L",
            "remote" => "-R",
            "dynamic" => "-D",
            _ => return Err("Invalid forwarding type.".into()),
        };
        args.extend([
            "-N".into(),
            "-o".into(),
            "ExitOnForwardFailure=yes".into(),
            flag.into(),
            specification,
        ]);
    } else {
        args.push("-tt".into());
    }
    args.extend(["--".into(), host.address.clone()]);
    if forward.is_none() && (settings.detect_os || !host.startup.is_empty()) {
        if host.startup.contains('\0') || host.startup.len() > 128 * 1024 {
            return Err("Invalid startup snippet.".into());
        }
        let mut command = String::new();
        if settings.detect_os {
            command.push_str("printf '\\033]777;tabius-os=%s\\007' \"$(if [ -r /etc/os-release ]; then . /etc/os-release; printf '%s' \"$ID\"; else uname -s 2>/dev/null; fi)\"; ");
        }
        if !host.startup.is_empty() {
            command.push_str(&host.startup);
            command.push('\n');
        }
        command.push_str("exec \"${SHELL:-/bin/sh}\" -l");
        args.push(command);
    }
    Ok(args)
}
#[cfg(test)]
mod tests {
    use super::*;
    use portable_pty::ExitStatus;

    #[test]
    fn eof_marks_a_recent_terminal_exit_as_manual() {
        let now = Instant::now();
        let mut input = ExitInput::default();
        let success = ExitStatus::with_exit_code(0);
        assert!(!input.confirms_exit(&success, now));

        input.record("\x04", now);
        assert!(input.confirms_exit(&success, now));
        assert!(input.confirms_exit(&ExitStatus::with_exit_code(1), now));
        assert!(!input.confirms_exit(&ExitStatus::with_exit_code(255), now));
        assert!(!input.confirms_exit(&ExitStatus::with_signal("SIGTERM"), now));
        assert!(!input.confirms_exit(&success, now + Duration::from_secs(6)));

        input.record("ls\r", now);
        assert!(!input.confirms_exit(&success, now));
    }

    #[test]
    fn submitted_logout_commands_mark_an_exit_as_manual() {
        let now = Instant::now();
        let mut input = ExitInput::default();
        let success = ExitStatus::with_exit_code(0);
        input.record("e", now);
        input.record("xit", now);
        assert!(!input.confirms_exit(&success, now));
        input.record("\r", now);
        assert!(input.confirms_exit(&success, now));

        input.record("echo exit\r", now);
        assert!(!input.confirms_exit(&success, now));
        input.record("exitz\x7f 42\r", now);
        assert!(input.confirms_exit(&ExitStatus::with_exit_code(42), now));
        input.record("\x1b[200~logout\x1b[201~", now);
        input.record("\r", now);
        assert!(input.confirms_exit(&success, now));
    }

    fn host() -> Host {
        Host {
            address: "example.com".into(),
            port: 22,
            username: "alice".into(),
            key_id: String::new(),
            agent_forwarding: false,
            startup: String::new(),
            jump: String::new(),
            proxy: String::new(),
            env: String::new(),
            utf8: true,
            mosh: false,
        }
    }
    fn settings() -> Settings {
        Settings {
            emulator: "xterm-256color".into(),
            post_quantum: true,
            detect_os: false,
        }
    }
    #[test]
    fn session_settings_accept_workspace_field_names() {
        for detect_os in [true, false] {
            let mut payload = crate::workspace::settings();
            payload["detectOS"] = serde_json::json!(detect_os);
            let settings: Settings = serde_json::from_value(payload).unwrap();
            assert_eq!(settings.emulator, "xterm-256color");
            assert!(settings.post_quantum);
            assert_eq!(settings.detect_os, detect_os);
            let arguments = args(&host(), &settings, None, Path::new("/tmp/data")).unwrap();
            assert_eq!(
                arguments.iter().any(|arg| arg.contains("tabius-os=")),
                detect_os
            );
            assert_eq!(
                arguments.iter().any(|arg| arg.contains("/etc/os-release")),
                detect_os
            );
        }
    }
    #[test]
    fn rejects_options_and_shell_characters() {
        for value in [
            "-oProxyCommand=bad",
            "a;touch /tmp/x",
            "$(id)",
            "user@host",
            "a\nb",
            "",
        ] {
            assert!(address(value).is_err());
        }
        assert!(address("2001:db8::1").is_ok());
    }
    #[test]
    fn preserves_security_and_disables_pq_explicitly() {
        let mut s = settings();
        s.post_quantum = false;
        let result = args(&host(), &s, None, Path::new("/tmp/data")).unwrap();
        assert!(result.contains(&"StrictHostKeyChecking=yes".into()));
        assert!(result.contains(&"KexAlgorithms=-mlkem*,sntrup*".into()));
        assert!(result.windows(2).any(|a| a == ["--", "example.com"]));
    }
    #[test]
    fn managed_jump_keys_are_scoped_to_their_own_openssh_clients() {
        let dir = tempfile::tempdir().unwrap();
        let first = uuid::Uuid::new_v4().to_string();
        let second = uuid::Uuid::new_v4().to_string();
        let mut target = host();
        target.jump = "proxy:22,a@[::1]:2200,b@[::1]:2222".into();
        let saved = [
            serde_json::json!({"address":"::1","username":"a","port":2200,"proxy":"proxy:22","keyId":first}),
            serde_json::json!({"address":"::1","username":"b","port":2222,"jump":"proxy:22,a@[::1]:2200","keyId":second}),
        ];
        let (config, keys) = configure_jumps(&mut target, &saved, dir.path()).unwrap();
        assert_eq!(keys.len(), 2);
        crate::host_key::config(dir.path(), Path::new("/app"), &config).unwrap();
        let route: Vec<_> = target.jump.split(',').collect();
        assert_eq!(route[0], "proxy:22");
        for (index, user, port, key, other) in [
            (1, "a", "2200", &first, &second),
            (2, "b", "2222", &second, &first),
        ] {
            let alias = route[index]
                .strip_prefix(&format!("{user}@"))
                .unwrap()
                .strip_suffix(&format!(":{port}"))
                .unwrap();
            let output = std::process::Command::new(program("ssh").unwrap())
                .args(["-G", "-F"])
                .arg(dir.path().join("ssh_config"))
                .arg(alias)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let options = String::from_utf8(output.stdout).unwrap();
            assert!(options.contains("hostname ::1"));
            assert!(options.contains("identitiesonly yes"));
            assert!(options.contains(key));
            assert!(!options.contains(other));
            assert!(options.contains("stricthostkeychecking true"));
        }
    }

    #[test]
    fn unmatched_routes_keep_openssh_defaults_and_conflicting_keys_are_rejected() {
        let mut target = host();
        target.jump = "alice@jump:22".into();
        let saved = serde_json::json!({"address":"jump","username":"alice","port":22,"keyId":""});
        let mut keyed = saved.clone();
        keyed["keyId"] = serde_json::json!(uuid::Uuid::new_v4());
        for hosts in [&[][..], std::slice::from_ref(&saved)] {
            let (config, keys) = configure_jumps(&mut target, hosts, Path::new(".")).unwrap();
            assert!(config.is_empty() && keys.is_empty());
            assert_eq!(target.jump, "alice@jump:22");
        }
        assert!(configure_jumps(&mut target, &[saved, keyed], Path::new(".")).is_err());
    }

    #[test]
    fn validates_jump_and_environment() {
        let mut h = host();
        h.jump = "alice@bastion:22".into();
        h.env = "APP_ENV=production".into();
        assert!(args(&h, &settings(), None, Path::new("/tmp")).is_ok());
        h.jump = "bastion;id".into();
        assert!(args(&h, &settings(), None, Path::new("/tmp")).is_err());
        h.jump.clear();
        h.env = "A=one two".into();
        assert!(args(&h, &settings(), None, Path::new("/tmp")).is_err());
    }
    #[test]
    fn all_forward_modes_and_ipv6() {
        for (kind, flag) in [("local", "-L"), ("remote", "-R"), ("dynamic", "-D")] {
            let mut f = Forward {
                kind: kind.into(),
                bind_address: "::1".into(),
                bind_port: 8080,
                destination: "::1".into(),
                destination_port: 80,
            };
            let result = args(&host(), &settings(), Some(&f), Path::new("/tmp")).unwrap();
            assert!(result.contains(&flag.into()));
            assert!(result.contains(&"-N".into()));
            assert!(!result.contains(&"-tt".into()));
            f.bind_address = "0.0.0.0".into();
            assert!(args(&host(), &settings(), Some(&f), Path::new("/tmp")).is_err());
        }
    }
}
