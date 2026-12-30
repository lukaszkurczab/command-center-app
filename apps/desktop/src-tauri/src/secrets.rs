//! The owner's secrets live in the login Keychain and nowhere else. Only the host reads them (blueprint 9.5):
//! the window can store or clear one, the runtime can ask for one, and neither can list them.

use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

const SERVICE: &str = "dev.commandcenter.desktop";

/// A mailbox password, named by its address, or the key that reads a project's visits, named by the HTTPS origin of its counter. Nothing else is kept here, so nothing else can be asked for.
pub fn valid(name: &str) -> bool {
    name.strip_prefix("mail:").is_some_and(|address| {
        (3..=200).contains(&address.len()) && address.contains('@') && !address.chars().any(|c| c.is_whitespace() || c.is_control())
    }) || name.strip_prefix("analytics:https://").is_some_and(|host| {
        (1..=190).contains(&host.len()) && host.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase() || b"-.:".contains(&b))
    })
}

pub fn set(name: &str, value: &str) -> Result<(), String> {
    set_generic_password(SERVICE, name, value.as_bytes()).map_err(|error| error.to_string())
}

/// None when there is no such secret, and also when the owner refuses the system's question.
pub fn get(name: &str) -> Option<String> {
    String::from_utf8(get_generic_password(SERVICE, name).ok()?).ok()
}

pub fn clear(name: &str) {
    let _ = delete_generic_password(SERVICE, name);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_mailbox_password_and_an_analytics_key_can_be_named() {
        assert!(valid("mail:someone@example.com"));
        assert!(valid("analytics:https://api.demo.example:8443"));
        for name in ["", "mail:", "mail:no-at-sign", "mail:a b@example.com", "mail:a@b\n", "login", "github:token", "Mail:a@example.com", "analytics:", "analytics:123456789", "analytics:https://", "analytics:http://api.demo.example", "analytics:https://api.demo.example/path", "analytics:https://api.demo.example?x", "analytics:https://API.demo.example"] {
            assert!(!valid(name), "{name:?}");
        }
    }

    /// Touches the real login Keychain, so it runs only when asked for: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn a_secret_comes_back_as_it_was_stored_and_is_gone_after_clearing() {
        let name = "mail:self-check@example.invalid";
        set(name, "zażółć gęślą jaźń \" ' \\ 🙂").unwrap();
        assert_eq!(get(name).as_deref(), Some("zażółć gęślą jaźń \" ' \\ 🙂"));
        set(name, "second").unwrap();
        assert_eq!(get(name).as_deref(), Some("second"));
        clear(name);
        assert_eq!(get(name), None);
    }
}
