//! Fetching pages and pictures for link previews (the core's `webFetch`), and a link's video
//! for the core to send as a file (`webDownload`), under the address rules of
//! `packages/core/src/links.ts` and zuna-web's `server/internal/webhost/address.go`.
//!
//! A public name can lead to this machine or a private network, and what a preview
//! found there would go into the message. So names are resolved here, refused if any
//! address they lead to is private, and the connection goes to the addresses that were
//! checked, with no moment between the check and the connection for the name to change.
//! Redirects are followed one at a time, each checked the same way. Through a proxy, which
//! resolves names itself, only names and addresses as they're written are refused (`client`).

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use url::Url;

const MAX_REDIRECTS: usize = 5;
const TIMEOUT: Duration = Duration::from_secs(10);
/// How long a download may go without a byte before it's given up on.
const STALL: Duration = Duration::from_secs(30);
const USER_AGENT: &str = "Mozilla/5.0 (compatible; Zuna link preview)";

/// Whether an IPv4 address is on this machine, a private network, or anywhere a public
/// page can't be (`privateIpv4` in links.ts).
fn private_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    a == 0
        || a == 10
        || a == 127
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 0 && (c == 0 || c == 2))
        || (a == 192 && b == 168)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || a >= 224
}

/// Besides this machine and private networks: documentation, and the ways of carrying
/// IPv4 inside IPv6, which can lead anywhere in IPv4 with none of the checks on it.
const PRIVATE_IPV6: &[(u128, u32)] = &[
    (0, 96),                                        // ::/96
    (0x0000_0000_0000_0000_ffff_0000_0000_0000, 96), // ::ffff:0:0:0/96, IPv4 translated into IPv6
    (0x0064_ff9b_0000_0000_0000_0000_0000_0000, 96), // 64:ff9b::/96
    (0x0064_ff9b_0001_0000_0000_0000_0000_0000, 48), // 64:ff9b:1::/48
    (0x0100_0000_0000_0000_0000_0000_0000_0000, 64), // 100::/64
    (0x2001_0000_0000_0000_0000_0000_0000_0000, 32), // 2001::/32
    (0x2001_0db8_0000_0000_0000_0000_0000_0000, 32), // 2001:db8::/32
    (0x2002_0000_0000_0000_0000_0000_0000_0000, 16), // 2002::/16
    (0xfc00_0000_0000_0000_0000_0000_0000_0000, 7),  // fc00::/7
    (0xfe80_0000_0000_0000_0000_0000_0000_0000, 10), // fe80::/10
    (0xfec0_0000_0000_0000_0000_0000_0000_0000, 10), // fec0::/10
    (0xff00_0000_0000_0000_0000_0000_0000_0000, 8),  // ff00::/8
];

fn private_ipv6(ip: Ipv6Addr) -> bool {
    let bits = u128::from(ip);
    // ::ffff:0:0/96, IPv4 written as IPv6, is judged as the IPv4 address it is.
    if bits >> 32 == 0xffff {
        return private_ipv4(Ipv4Addr::from(bits as u32));
    }
    PRIVATE_IPV6.iter().any(|&(network, prefix)| {
        let mask = if prefix == 0 { 0 } else { u128::MAX << (128 - prefix) };
        bits & mask == network & mask
    })
}

/// Whether an address, as a resolver gives it, is on this machine or a private network.
pub fn private_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => private_ipv4(ip),
        IpAddr::V6(ip) => private_ipv6(ip),
    }
}

/// Whether an address a resolver gave, with its port, leads anywhere private. A public page's
/// address names no interface, and `private_address` doesn't see one that does.
fn private_socket(address: &SocketAddr) -> bool {
    matches!(address, SocketAddr::V6(v6) if v6.scope_id() != 0) || private_address(address.ip())
}

/// Names that only mean something on this machine or its network.
pub fn local_name(host: &str) -> bool {
    let name = host.trim_end_matches('.').to_ascii_lowercase();
    !name.contains('.')
        || [".localhost", ".local", ".internal", ".intranet", ".lan", ".home", ".corp", ".home.arpa"].iter().any(|suffix| name.ends_with(suffix))
}

/// Whether a link may be fetched for a preview: HTTPS to somewhere public, on the usual
/// port, with nobody's name or password in it (`previewable` in links.ts).
pub fn previewable(url: &Url) -> bool {
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.host() {
        Some(url::Host::Ipv4(ip)) => !private_ipv4(ip),
        Some(url::Host::Ipv6(ip)) => !private_ipv6(ip),
        Some(url::Host::Domain(name)) => !local_name(name),
        None => false,
    }
}

/// Resolves names for previews, refusing any that leads anywhere private. The client
/// connects to the addresses given here, so what was checked is what's reached.
struct CheckedResolver;

impl reqwest::dns::Resolve for CheckedResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            if local_name(&host) {
                return Err("That address is on your local network.".into());
            }
            let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 443)).await?.collect();
            if addresses.is_empty() || addresses.iter().any(private_socket) {
                return Err("That address is on your local network.".into());
            }
            Ok(Box::new(addresses.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// A client for previews alone: no cookies, the checked resolver, and each redirect checked.
///
/// Through a proxy nothing is resolved here, as the proxy resolves names: a link is refused by
/// its name and its address alone (`previewable`), and where a name leads is the proxy's to
/// decide, as with a proxy for the whole system.
pub fn client(tls: rustls::ClientConfig) -> reqwest::Client {
    let builder = super::net::client().use_preconfigured_tls(tls);
    let builder = if super::net::proxy().is_some() { builder } else { builder.dns_resolver(Arc::new(CheckedResolver)) };
    builder
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > MAX_REDIRECTS {
                attempt.error("Too many redirects.")
            } else if previewable(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("The page redirected somewhere previews can't go.")
            }
        }))
        .connect_timeout(TIMEOUT)
        .user_agent(USER_AGENT)
        .build()
        .expect("a client for link previews")
}

/// Fetches a page or picture, keeping at most `max_bytes`: its address in the end, its
/// type, and its start.
pub async fn fetch(client: &reqwest::Client, url: &str, max_bytes: usize) -> Result<(String, String, Vec<u8>), String> {
    let unavailable = || "The page isn't available.".to_string();
    let parsed = Url::parse(url).map_err(|_| unavailable())?;
    if !previewable(&parsed) {
        return Err(unavailable());
    }
    let work = async {
        let mut response = client
            .get(parsed)
            .header("accept", "text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.5")
            .send()
            .await
            .map_err(|error| {
                log::debug!("link preview: {}", super::runtime::describe_request_error(&error));
                unavailable()
            })?;
        if !response.status().is_success() {
            log::debug!("link preview: {}", response.status());
            return Err(unavailable());
        }
        let final_url = response.url().to_string();
        let mime = response.headers().get("content-type").and_then(|value| value.to_str().ok()).unwrap_or("").to_string();
        let mut body = Vec::new();
        // Only as much as a preview needs, however large the page is.
        while body.len() < max_bytes {
            match response.chunk().await {
                Ok(Some(chunk)) => body.extend_from_slice(&chunk),
                Ok(None) => break,
                Err(_) if !body.is_empty() => break,
                Err(_) => return Err(unavailable()),
            }
        }
        body.truncate(max_bytes);
        Ok((final_url, mime, body))
    };
    tokio::time::timeout(TIMEOUT, work).await.map_err(|_| unavailable())?
}

/// Downloads a public file into a new file at `path`, by the rules a preview's page is fetched
/// by, and refuses one over `max_bytes` rather than keep part of it: a link's video, which the
/// core sends as a file of the message. Its address in the end, and its type.
pub async fn download(client: &reqwest::Client, url: &str, max_bytes: u64, path: &std::path::Path) -> Result<(String, String), String> {
    let unavailable = || "The file isn't available.".to_string();
    let parsed = Url::parse(url).map_err(|_| unavailable())?;
    if !previewable(&parsed) {
        return Err(unavailable());
    }
    let response = tokio::time::timeout(TIMEOUT, client.get(parsed).header("accept", "video/*,*/*;q=0.5").send())
        .await
        .map_err(|_| unavailable())?
        .map_err(|error| {
            log::debug!("link video: {}", super::runtime::describe_request_error(&error));
            unavailable()
        })?;
    if !response.status().is_success() {
        log::debug!("link video: {}", response.status());
        return Err(unavailable());
    }
    let final_url = response.url().to_string();
    let mime = response.headers().get("content-type").and_then(|value| value.to_str().ok()).unwrap_or("").to_string();
    save(response, max_bytes, path).await.inspect_err(|_| {
        std::fs::remove_file(path).ok();
    })?;
    Ok((final_url, mime))
}

/// Writes what a response brings to a new file, failing if it's over `max_bytes`, empty, or stalls.
async fn save(mut response: reqwest::Response, max_bytes: u64, path: &std::path::Path) -> Result<(), String> {
    use std::io::Write;
    let too_big = || "The file is too big.".to_string();
    if response.content_length().is_some_and(|length| length > max_bytes) {
        return Err(too_big());
    }
    let mut file = std::io::BufWriter::new(std::fs::File::create_new(path).map_err(|error| error.to_string())?);
    let mut written = 0u64;
    loop {
        let chunk = tokio::time::timeout(STALL, response.chunk())
            .await
            .map_err(|_| "The download stalled.".to_string())?
            .map_err(|_| "The download was cut off.".to_string())?;
        let Some(chunk) = chunk else { break };
        written += chunk.len() as u64;
        if written > max_bytes {
            return Err(too_big());
        }
        file.write_all(&chunk).map_err(|error| error.to_string())?;
    }
    file.flush().map_err(|error| error.to_string())?;
    if written == 0 {
        return Err("The file is empty.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_addresses_are_refused() {
        for address in ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::"] {
            assert!(private_address(address.parse().unwrap()), "{address} should be private");
        }
        for address in ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:1.1.1.1"] {
            assert!(!private_address(address.parse().unwrap()), "{address} should be public");
        }
    }

    #[test]
    fn ipv4_translated_into_ipv6_and_addresses_with_a_zone_are_refused() {
        for address in ["::ffff:0:127.0.0.1", "::ffff:0:7f00:1", "::ffff:0:808:808"] {
            assert!(private_address(address.parse().unwrap()), "{address} should be private");
        }
        // As a resolver gives them: a public address with a zone is refused, without one it isn't.
        for (address, zone, private) in [("2606:4700:4700::1111", 1, true), ("64:ff9b::a9fe:a9fe", 1, true), ("fec0::1", 2, true), ("2606:4700:4700::1111", 0, false)] {
            let socket = SocketAddr::V6(std::net::SocketAddrV6::new(address.parse().unwrap(), 443, 0, zone));
            assert_eq!(private_socket(&socket), private, "{socket}");
        }
        assert!(private_socket(&"127.0.0.1:443".parse().unwrap()));
        assert!(!private_socket(&"1.1.1.1:443".parse().unwrap()));
        let ok = |text: &str| Url::parse(text).map(|url| previewable(&url)).unwrap_or(false);
        for link in ["https://[::ffff:0:127.0.0.1]/", "https://[64:ff9b::169.254.169.254%251]/", "https://[fec0::1%25eth0]/", "https://[2606:4700::1111%251]/"] {
            assert!(!ok(link), "{link} should be refused");
        }
    }

    /// A server on this machine answering every request with `body`, `length` saying how long.
    async fn serve(body: Vec<u8>, length: Option<usize>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let body = body.clone();
                tokio::spawn(async move {
                    let mut request = [0u8; 1024];
                    socket.read(&mut request).await.ok();
                    let length = length.map(|length| format!("content-length: {length}\r\n")).unwrap_or_default();
                    let head = format!("HTTP/1.1 200 OK\r\ncontent-type: video/mp4\r\n{length}connection: close\r\n\r\n");
                    socket.write_all(head.as_bytes()).await.ok();
                    socket.write_all(&body).await.ok();
                });
            }
        });
        format!("http://{address}/video.mp4")
    }

    #[test]
    fn a_download_is_kept_whole_or_not_at_all() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let dir = std::env::temp_dir().join(format!("zuna-web-download-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let client = reqwest::Client::new();
            let video: Vec<u8> = (0..300_000u32).map(|i| (i * 7) as u8).collect();
            let get = |url: String| {
                let client = client.clone();
                async move { client.get(url).send().await.unwrap() }
            };

            let url = serve(video.clone(), Some(video.len())).await;
            let whole = dir.join("whole.download");
            save(get(url.clone()).await, video.len() as u64, &whole).await.unwrap();
            assert_eq!(std::fs::read(&whole).unwrap(), video);

            // Said to be too big, or found to be as it comes, it's refused.
            assert!(save(get(url).await, video.len() as u64 - 1, &dir.join("said.download")).await.is_err());
            let unsaid = serve(video.clone(), None).await;
            assert!(save(get(unsaid).await, 1000, &dir.join("found.download")).await.is_err());
            let nothing = serve(Vec::new(), Some(0)).await;
            assert!(save(get(nothing).await, 1000, &dir.join("empty.download")).await.is_err());
            // Never over a file that's there.
            assert!(save(get(serve(video.clone(), None).await).await, video.len() as u64, &whole).await.is_err());

            // Only public HTTPS is downloaded, as for a preview.
            let web = reqwest::Client::new();
            assert!(download(&web, "http://127.0.0.1:1/video.mp4", 1000, &dir.join("local.download")).await.is_err());
            assert!(!dir.join("local.download").exists());
            std::fs::remove_dir_all(&dir).ok();
        });
    }

    #[test]
    fn only_public_https_on_the_usual_port_is_previewable() {
        let ok = |text: &str| previewable(&Url::parse(text).unwrap());
        assert!(ok("https://example.com/page"));
        assert!(!ok("http://example.com/"));
        assert!(!ok("https://example.com:8443/"));
        assert!(!ok("https://user:pass@example.com/"));
        assert!(!ok("https://localhost/"));
        assert!(!ok("https://printer.local/"));
        assert!(!ok("https://intranet/"));
        assert!(!ok("https://127.0.0.1/"));
        assert!(!ok("https://[::1]/"));
        assert!(ok("https://1.1.1.1/"));
    }
}
