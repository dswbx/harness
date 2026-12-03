//! Public hosts only (`Opts::public_only`, for Link Previews, ADR 0036): a URL a web page names must
//! not reach this machine or the local network. Checked on three paths: the URL before the first
//! request and every redirect (`check_url`, for `localhost` names and IP literals, which are not
//! resolved), and every resolved name (`PublicResolver`, which also covers DNS that changes between
//! checks). Proxy hosts from the environment are resolved as they are.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::LazyLock;

use reqwest::Url;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};

/// Whether `ip` is on the public internet: not loopback, private (RFC 1918, fc00::/7), link-local
/// (169.254/16, fe80::/10), unspecified or "this network" (0/8), carrier-grade NAT (100.64/10),
/// multicast or broadcast. IPv4 inside IPv6 (mapped, NAT64) counts as that IPv4.
pub(crate) fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => embedded_v4(v6).map_or_else(|| public_v6(v6), public_v4),
    }
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    let cgnat = a == 100 && (64..128).contains(&b);
    !(a == 0 || ip.is_loopback() || ip.is_private() || ip.is_link_local() || cgnat || ip.is_multicast() || ip.is_broadcast())
}

fn public_v6(ip: Ipv6Addr) -> bool {
    let first = ip.segments()[0];
    let unique_local = first & 0xfe00 == 0xfc00;
    let link_local = first & 0xffc0 == 0xfe80;
    !(ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() || unique_local || link_local)
}

/// The IPv4 address in an IPv4-mapped (`::ffff:a.b.c.d`) or NAT64 (`64:ff9b::a.b.c.d`) address.
fn embedded_v4(ip: Ipv6Addr) -> Option<Ipv4Addr> {
    ip.to_ipv4_mapped().or_else(|| {
        let s = ip.segments();
        (s[..6] == [0x64, 0xff9b, 0, 0, 0, 0]).then(|| Ipv4Addr::from((u32::from(s[6]) << 16) | u32::from(s[7])))
    })
}

/// `localhost` and its subdomains (RFC 6761), which resolve to this machine.
fn local_name(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    h == "localhost" || h.ends_with(".localhost")
}

fn refused(host: &str) -> String {
    format!("{host} is on this machine or a private network")
}

/// Refuses a URL whose host is `localhost` or an IP literal that is not public. Other names are
/// checked when they are resolved (`PublicResolver`).
pub(crate) fn check_url(u: &Url) -> Result<(), String> {
    let Some(host) = u.host_str() else { return Err(format!("{u} has no host")) };
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let ok = match bare.parse::<IpAddr>() {
        Ok(ip) => is_public(ip),
        Err(_) => !local_name(host),
    };
    if ok { Ok(()) } else { Err(refused(host)) }
}

/// Hosts of the proxies set in the environment (reqwest reads the same variables): they may be on
/// this machine and are not filtered.
static PROXY_HOSTS: LazyLock<Vec<String>> = LazyLock::new(|| {
    ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .filter_map(|v| {
            let v = v.trim();
            let v = if v.contains("://") { v.to_owned() } else { format!("http://{v}") };
            Url::parse(&v).ok()?.host_str().map(str::to_ascii_lowercase)
        })
        .collect()
});

/// The system resolver, but only public addresses (see `is_public`) come back. A name with none
/// fails, so the request does.
pub(crate) struct PublicResolver;

impl Resolve for PublicResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let proxy = PROXY_HOSTS.iter().any(|p| p.eq_ignore_ascii_case(&host));
            if !proxy && local_name(&host) {
                return Err(refused(&host).into());
            }
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await?.filter(|a| proxy || is_public(a.ip())).collect();
            if addrs.is_empty() {
                return Err(refused(&host).into());
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn private_and_local_addresses_are_not_public() {
        for s in [
            "127.0.0.1",
            "127.8.9.10",
            "10.1.2.3",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "0.1.2.3",
            "100.64.0.1",
            "100.127.255.254",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "febf::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "64:ff9b::a9fe:a9fe",
        ] {
            assert!(!is_public(ip(s)), "{s}");
        }
    }

    #[test]
    fn other_addresses_are_public() {
        for s in [
            "93.184.216.34",
            "1.1.1.1",
            "100.63.255.255",
            "100.128.0.1",
            "172.32.0.1",
            "192.169.0.1",
            "2001:db8::1",
            "2606:4700::1111",
            "::ffff:8.8.8.8",
            "64:ff9b::808:808",
            "fec0::1",
        ] {
            assert!(is_public(ip(s)), "{s}");
        }
    }

    #[test]
    fn urls_with_local_hosts_or_private_ip_literals_are_refused() {
        let check = |s: &str| check_url(&Url::parse(s).unwrap());
        for bad in [
            "https://localhost/",
            "https://LOCALHOST.:8443/x",
            "https://app.localhost/",
            "https://127.0.0.1/",
            "https://0x7f.1/",
            "https://2130706433/",
            "https://10.0.0.5:8080/a",
            "https://169.254.169.254/latest/meta-data",
            "https://[::1]/",
            "https://[fe80::1]/",
            "https://[::ffff:192.168.0.1]/",
        ] {
            let e = check(bad).unwrap_err();
            assert!(e.contains("private network"), "{bad}: {e}");
        }
        for ok in ["https://example.test/", "https://93.184.216.34/", "https://[2606:4700::1111]/", "https://localhost.example.test/"] {
            assert_eq!(check(ok), Ok(()), "{ok}");
        }
    }

    #[tokio::test]
    async fn the_resolver_refuses_localhost_names() {
        let e = PublicResolver.resolve("localhost".parse().unwrap()).await.err().unwrap();
        assert!(e.to_string().contains("private network"), "{e}");
        assert!(PublicResolver.resolve("a.localhost".parse().unwrap()).await.is_err());
    }
}
