//! The CashGuard desktop app: Keel's desktop shell and sync's Rust side (the crate `keel`), with
//! CashGuard's names.

/// CashGuard's names in Keel. Literal values, as on users' devices and on the wire: the portable
/// folder holds a portable copy's data, and PCs on older builds pair and sync by the others.
/// Never change them (`keel_config_is_unchanged` pins them).
pub const KEEL: keel::Config = keel::Config {
    desktop: keel::desktop::Config { portable_dir: "CashGuard-data" },
    sync: keel::sync::Config {
        default_port: 47652,
        code_prefix: "CG1",
        channel_label: "cashguard",
        service_type: "_cashguard._tcp.local.",
        mdns_host_prefix: "cashguard-",
        tls_name: "cashguard",
        pair_hash_prefix: "cashguard-pair-v2",
        thread_name: "cashguard-sync",
    },
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    keel::desktop::builder(&KEEL).run(tauri::generate_context!()).expect("error while running the CashGuard desktop app");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keel_config_is_unchanged() {
        assert_eq!(KEEL, keel::known::CASHGUARD);
    }
}
