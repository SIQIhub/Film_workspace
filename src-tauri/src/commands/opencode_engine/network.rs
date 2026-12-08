use super::{BTreeMap, MediaNetworkRouteDto, OpenCodeProviderSyncInput};

#[derive(Default)]
struct Proxies {
    http: String,
    https: String,
    bypass: String,
}

#[cfg(windows)]
fn system_proxies() -> Result<Proxies, String> {
    use windows_sys::Win32::{Foundation::GlobalFree, Networking::WinHttp::*};
    let mut settings = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
    // WinHTTP returns three independently allocated, NUL-terminated strings.
    let take_string = |ptr: *mut u16| unsafe {
        if ptr.is_null() {
            return String::new();
        }
        let len = (0..).take_while(|i| *ptr.add(*i) != 0).count();
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
        GlobalFree(ptr.cast());
        text
    };
    if unsafe { WinHttpGetIEProxyConfigForCurrentUser(&mut settings) } == 0 {
        return Err("无法读取 Windows 当前用户的系统代理。".into());
    }
    let server = take_string(settings.lpszProxy);
    let pac = take_string(settings.lpszAutoConfigUrl);
    let bypass = take_string(settings.lpszProxyBypass);
    if !pac.is_empty() {
        return Err("当前 OpenCode 未能解析系统 PAC 路由，本次未发送。".into());
    }
    let for_scheme = |scheme| {
        if !server.contains('=') {
            return server.clone();
        }
        server
            .split(';')
            .filter_map(|p| p.trim().split_once('='))
            .find(|(name, _)| *name == scheme)
            .map(|(_, addr)| addr.to_string())
            .unwrap_or_default()
    };
    Ok(Proxies {
        http: for_scheme("http"),
        https: for_scheme("https"),
        bypass,
    })
}

#[cfg(target_os = "macos")]
fn system_proxies() -> Result<Proxies, String> {
    let output = std::process::Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .output()
        .map_err(|_| "无法读取 macOS 系统代理。")?;
    if !output.status.success() {
        return Err("无法读取 macOS 系统代理。".into());
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let fields: BTreeMap<_, _> = text
        .lines()
        .filter_map(|line| line.trim().split_once(" : "))
        .collect();
    if fields.get("ProxyAutoConfigEnable") == Some(&"1")
        || fields.get("ProxyAutoDiscoveryEnable") == Some(&"1")
    {
        return Err("当前 OpenCode 未能解析系统自动代理路由，本次未发送。".into());
    }
    let for_scheme = |scheme: &str| {
        if fields.get(format!("{scheme}Enable").as_str()) != Some(&"1") {
            return String::new();
        }
        let addr = fields
            .get(format!("{scheme}Proxy").as_str())
            .copied()
            .unwrap_or_default();
        match fields.get(format!("{scheme}Port").as_str()) {
            Some(port) => format!("{addr}:{port}"),
            None => addr.to_owned(),
        }
    };
    let mut bypass: Vec<_> = fields
        .iter()
        .filter(|(k, _)| k.parse::<usize>().is_ok())
        .map(|(_, v)| *v)
        .collect();
    if fields.get("ExcludeSimpleHostnames") == Some(&"1") {
        bypass.push("<local>");
    }
    Ok(Proxies {
        http: for_scheme("HTTP"),
        https: for_scheme("HTTPS"),
        bypass: bypass.join(";"),
    })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn system_proxies() -> Result<Proxies, String> {
    Ok(Proxies::default())
}

pub(super) fn apply(
    env: &mut BTreeMap<String, String>,
    network: Option<&MediaNetworkRouteDto>,
    providers: &[OpenCodeProviderSyncInput],
) -> Result<(), String> {
    let inherited = |key: &str| {
        std::env::var(key)
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| {
                std::env::var(key.to_ascii_lowercase())
                    .ok()
                    .filter(|v| !v.is_empty())
            })
    };
    let mut proxies = match network.map(|n| n.route.trim()).unwrap_or("system") {
        "system" | "" => {
            let http = inherited("HTTP_PROXY").or_else(|| inherited("ALL_PROXY"));
            let https = inherited("HTTPS_PROXY").or_else(|| inherited("ALL_PROXY"));
            let system = if http.is_some() && https.is_some() {
                Proxies::default()
            } else {
                system_proxies()?
            };
            Proxies {
                http: http.unwrap_or(system.http),
                https: https.unwrap_or(system.https),
                bypass: inherited("NO_PROXY").unwrap_or(system.bypass),
            }
        }
        "direct" => Proxies::default(),
        "custom-proxy" => {
            let url = network
                .and_then(|n| n.custom_proxy_url.as_deref())
                .unwrap_or_default()
                .trim();
            crate::commands::http::validated_custom_proxy(url)?;
            Proxies {
                http: url.into(),
                https: url.into(),
                bypass: String::new(),
            }
        }
        _ => return Err("不支持的 OpenCode 网络路由。".into()),
    };
    let rules: Vec<_> = proxies
        .bypass
        .split([';', ','])
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .collect();
    let mut bypass: Vec<String> = rules
        .iter()
        .filter(|r| **r != "<local>")
        .map(|r| r.trim_start_matches("*.").to_string())
        .collect();
    // Native bypass lists also allow prefix wildcards and simple local names.
    for host in providers.iter().filter_map(|p| {
        reqwest::Url::parse(p.base_url.as_deref()?)
            .ok()?
            .host_str()
            .map(str::to_owned)
    }) {
        if rules.iter().any(|r| {
            (*r == "<local>" && !host.contains('.'))
                || (r.ends_with('*') && host.starts_with(r.trim_end_matches('*')))
        }) {
            bypass.push(host);
        }
    }
    for url in [&mut proxies.http, &mut proxies.https] {
        if !url.is_empty() {
            if !url.contains("://") {
                url.insert_str(0, "http://");
            }
            crate::commands::http::validated_custom_proxy(url)?;
        }
    }
    for (key, value) in [
        ("HTTP_PROXY", proxies.http),
        ("HTTPS_PROXY", proxies.https),
        ("ALL_PROXY", String::new()),
        ("NO_PROXY", bypass.join(",")),
    ] {
        env.insert(key.into(), value.clone());
        #[cfg(not(windows))]
        env.insert(key.to_ascii_lowercase(), value);
    }
    Ok(())
}
