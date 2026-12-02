'use strict';

const dgram = require('node:dgram');
const { httpRequest, xmlTag, xmlBlocks, xmlEscape, isLanHost, errMsg } = require('./util');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGETS = ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2', 'ssdp:all'];
const MAX_MAPPINGS = 64;
const MAX_RESPONSES = 64; // distinct SSDP LOCATIONs kept per search; a flood from one device cannot grow this further
const MAX_BODY = 128 * 1024; // UPnP descriptions and SOAP answers are a few KB; anything bigger is refused
const SERVICE_TYPE_RE = /^urn:[\w:.-]+$/;

function mSearch(st) {
  return Buffer.from(
    'M-SEARCH * HTTP/1.1\r\n' +
      `HOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n` +
      'MAN: "ssdp:discover"\r\n' +
      'MX: 2\r\n' +
      `ST: ${st}\r\n` +
      'USER-AGENT: Bastion/0.1 UPnP/1.1\r\n\r\n',
  );
}

function parseHeaders(text) {
  const h = {};
  for (const line of text.split(/\r?\n/).slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return h;
}

// Sends M-SEARCH to the multicast group and straight to the gateway. Resolves after waitMs with
// { responses: [{ from, location, st, server, usn }] (deduplicated by LOCATION, at most MAX_RESPONSES),
//   socketFailed: boolean (the socket could not be opened, bound or used to send, so silence proves nothing),
//   errors }.
function ssdpSearch(localIp, gatewayIp, waitMs = 2500) {
  return new Promise((resolve) => {
    const found = new Map();
    const errors = [];
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch (err) {
      resolve({ responses: [], socketFailed: true, errors: [`SSDP socket failed: ${errMsg(err)}`] });
      return;
    }
    let closed = false;
    let socketFailed = false;
    let sent = 0;
    const finish = () => {
      if (closed) return;
      closed = true;
      try {
        sock.close();
      } catch {
        // already closed
      }
      // Nothing went out at all: the search never happened.
      if (!sent) socketFailed = true;
      resolve({ responses: [...found.values()], socketFailed, errors });
    };
    let bound = false;
    // Armed before bind: a bind failure arrives as an async 'error' event and must not hang the scan.
    const timer = setTimeout(finish, waitMs + 500);
    sock.on('error', (err) => {
      if (err && err.code === 'ECONNRESET') return; // ICMP noise on Windows
      errors.push(`SSDP: ${errMsg(err)}`);
      if (!bound) {
        socketFailed = true;
        clearTimeout(timer);
        finish();
      }
    });
    sock.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      if (!/^HTTP\/1\.[01]\s+200/i.test(text) && !/^NOTIFY/i.test(text)) return;
      const h = parseHeaders(text);
      if (!h.location) return;
      if (!found.has(h.location) && found.size < MAX_RESPONSES) found.set(h.location, { from: rinfo.address, location: h.location, st: h.st || h.nt || '', server: h.server || '', usn: h.usn || '' });
    });
    const sendAll = () => {
      for (const st of SEARCH_TARGETS) {
        const buf = mSearch(st);
        const cb = (err) => {
          if (!err) sent++;
          else if (errors.length < 8) errors.push(`SSDP send failed: ${errMsg(err)}`);
        };
        sock.send(buf, SSDP_PORT, SSDP_ADDR, cb);
        if (gatewayIp) sock.send(buf, SSDP_PORT, gatewayIp, cb);
      }
    };
    try {
      sock.bind(0, () => {
        bound = true;
        try {
          if (localIp) sock.setMulticastInterface(localIp);
        } catch {
          // keep the default interface
        }
        try {
          sock.setMulticastTTL(2);
        } catch {
          // default TTL is fine
        }
        try {
          sendAll();
          setTimeout(() => !closed && sendAll(), 700); // UDP gets lost; ask twice
        } catch (err) {
          errors.push(`SSDP send failed: ${errMsg(err)}`);
        }
        clearTimeout(timer);
        setTimeout(finish, waitMs);
      });
    } catch (err) {
      errors.push(`SSDP bind failed: ${errMsg(err)}`);
      socketFailed = true;
      clearTimeout(timer);
      finish();
    }
  });
}

function resolveUrl(base, rel) {
  try {
    return new URL(rel, base).toString();
  } catch {
    return null;
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

// LOCATION URLs come from whatever answered SSDP, so they are only followed when they point back at
// the router or at the device that answered (never a third host), at a literal RFC 1918 / ULA address
// (not link-local), over plain http. Returns { ok: true } or { ok: false, reason }.
function locationAllowed(location, { from = null } = {}) {
  let u;
  try {
    u = new URL(location);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (u.protocol !== 'http:') return { ok: false, reason: `uses ${u.protocol.replace(':', '')} instead of http` };
  if (u.username || u.password) return { ok: false, reason: 'carries credentials' };
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!isLanHost(host)) return { ok: false, reason: `host ${host} is not a private (RFC 1918 / ULA) address` };
  // Only the device that answered may be fetched: a LAN host must not be able to point Bastion at
  // the router (or anyone else) by answering with someone else's address.
  if (!from || host !== String(from).toLowerCase()) return { ok: false, reason: `host ${host} is not the device that answered` };
  return { ok: true };
}

function isValidServiceType(type) {
  return typeof type === 'string' && type.length <= 200 && SERVICE_TYPE_RE.test(type);
}

// Finds WANIPConnection / WANPPPConnection services in a device description.
// URLBase and controlURL come from whatever LAN device answered, so a control URL is kept only when it
// points at the same LAN address that served the description (never off the local network), and the
// service type is kept only when it is a plain URN (it goes into the SOAP body and SOAPAction header).
function findWanServices(xml, location) {
  const base = xmlTag(xml, 'URLBase') || location;
  const home = hostOf(location);
  const out = [];
  for (const block of xmlBlocks(xml, 'service')) {
    const type = xmlTag(block, 'serviceType') || '';
    if (!/WAN(IP|PPP)Connection/i.test(type) || !isValidServiceType(type)) continue;
    const control = xmlTag(block, 'controlURL');
    const url = control ? resolveUrl(base, control) : null;
    if (!url || !url.startsWith('http:')) continue;
    const host = hostOf(url);
    if (host && host === home && isLanHost(host.replace(/^\[|\]$/g, ''))) out.push({ type, controlUrl: url });
  }
  return out;
}

async function soap(service, action, args = {}) {
  if (!isValidServiceType(service.type) || !/^\w+$/.test(action)) {
    return { status: 0, body: '', error: 'Refused a UPnP request with an unexpected service type', truncated: false };
  }
  const argXml = Object.entries(args).map(([k, v]) => `<${k}>${xmlEscape(v)}</${k}>`).join('');
  const body =
    '<?xml version="1.0"?>\r\n' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${service.type}">${argXml}</u:${action}></s:Body></s:Envelope>`;
  return httpRequest(service.controlUrl, {
    privateOnly: true,
    method: 'POST',
    timeout: 3000,
    maxBytes: MAX_BODY,
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${service.type}#${action}"` },
    body,
  });
}

// { mappings, readable, problem }. readable is false when the router would not list its table at all,
// so "no mappings" cannot be claimed.
async function listMappings(service) {
  const mappings = [];
  let readable = true;
  let incomplete = false;
  let problem = null;
  for (let i = 0; i < MAX_MAPPINGS; i++) {
    const res = await soap(service, 'GetGenericPortMappingEntry', { NewPortMappingIndex: i });
    if (res.status !== 200) {
      // A SOAP fault 713 (SpecifiedArrayIndexInvalid) or 714 marks the end of the table.
      const code = res.status === 500 ? xmlTag(res.body, 'errorCode') : null;
      if (code !== '713' && code !== '714') {
        // At index 0 nothing was read; later, the list stopped early and may be incomplete.
        readable = false;
        const why = res.status === 0 ? `no answer (${res.error})` : `UPnP error ${code || res.status}`;
        problem = i === 0 ? why : `the list stopped after ${i} entr${i === 1 ? 'y' : 'ies'}: ${why}`;
      }
      break;
    }
    const port = Number(xmlTag(res.body, 'NewExternalPort'));
    if (!port) {
      if (i === 0) {
        readable = false;
        problem = 'the router answered without a readable entry';
      } else {
        incomplete = true;
        problem = `entry ${i + 1} could not be read, so the list after ${i} entr${i === 1 ? 'y' : 'ies'} may be incomplete`;
      }
      break;
    }
    mappings.push(mappingFromEntry(res.body));
  }
  return { mappings, readable, incomplete, problem };
}

// NewEnabled is '1' / '0' (some routers send 'true' / 'false'). A missing value counts as enabled,
// because the router listed the entry as part of its active table.
function mappingFromEntry(body) {
  const enabledRaw = (xmlTag(body, 'NewEnabled') || '').trim().toLowerCase();
  return {
    protocol: (xmlTag(body, 'NewProtocol') || '').toUpperCase(),
    externalPort: Number(xmlTag(body, 'NewExternalPort')) || null,
    internalClient: xmlTag(body, 'NewInternalClient') || '',
    internalPort: Number(xmlTag(body, 'NewInternalPort')) || null,
    description: xmlTag(body, 'NewPortMappingDescription') || '',
    enabled: !(enabledRaw === '0' || enabledRaw === 'false'),
    remoteHost: xmlTag(body, 'NewRemoteHost') || '',
  };
}

const IGD_HINT = /InternetGatewayDevice|WAN(IP|PPP)Connection/i;

// Decides what the SSDP search and description fetches prove (honesty rule 3).
//   'igd'      a LAN device described an Internet Gateway Device (UPnP port opening is on)
//   'no-igd'   the router itself answered SSDP, did not advertise an IGD, and every description it
//              served was read without finding one -> UPnP port opening is off (ok)
//   'unknown'  anything else; `reason` says why in plain language
function classifyUpnp({ socketFailed = false, responses = [], gatewayIp = null, igdFound = false, gatewayDescriptions = { read: 0, failed: 0 }, sendErrors = [] } = {}) {
  if (igdFound) return { outcome: 'igd', reason: null };
  if (socketFailed) {
    return {
      outcome: 'unknown',
      reason: 'Bastion could not open or use a network socket for the UPnP search (SSDP)' +
        (sendErrors.length ? ` (${sendErrors[0]})` : '') +
        ', so it could not ask the router. A firewall or security app on this computer can block this.',
    };
  }
  const fromGateway = gatewayIp ? responses.filter((r) => r.from === gatewayIp) : [];
  if (!gatewayIp) {
    return { outcome: 'unknown', reason: 'The router address is unknown, so Bastion cannot tell whether the router itself has UPnP port opening switched on.' };
  }
  if (!fromGateway.length) {
    const others = new Set(responses.map((r) => r.from)).size;
    const why = others
      ? `${others} other device${others === 1 ? '' : 's'} on your network answered the UPnP search (SSDP), but the router (${gatewayIp}) did not.`
      : `Nothing on your network answered the UPnP search (SSDP), including the router (${gatewayIp}).`;
    return {
      outcome: 'unknown',
      reason: `${why} Silence does not prove UPnP is off: it can also mean the router ignores these searches, multicast is blocked, Wi-Fi client isolation is on, or a firewall or VPN on this computer drops the replies.` +
        (sendErrors.length ? ` Sending the search also reported: ${sendErrors[0]}.` : ''),
    };
  }
  const advertised = fromGateway.some((r) => IGD_HINT.test(`${r.st} ${r.usn}`));
  if (advertised) {
    return { outcome: 'unknown', reason: `The router (${gatewayIp}) announced a UPnP Internet Gateway Device, but its description could not be read, so Bastion cannot tell what it allows.` };
  }
  if (gatewayDescriptions.failed > 0 || gatewayDescriptions.read === 0) {
    return { outcome: 'unknown', reason: `The router (${gatewayIp}) answered the UPnP search (SSDP), but ${gatewayDescriptions.read === 0 ? 'none' : 'not all'} of its device descriptions could be read, so Bastion cannot confirm that it offers no port-opening service.` };
  }
  return { outcome: 'no-igd', reason: null };
}

// { found, outcome, unknownReason, gatewayAnswered, location, server, friendlyName, manufacturer, modelName,
//   externalIp, services, mappings, mappingsReadable, mappingsProblem, errors }
async function upnpStatus({ localIp = null, gatewayIp = null } = {}) {
  const result = {
    found: false, outcome: 'unknown', unknownReason: null, gatewayAnswered: false,
    igdHost: null, igdIsRouter: null, routerReason: null, mappingsIncomplete: false,
    location: null, server: null, friendlyName: null, manufacturer: null, modelName: null,
    externalIp: null, services: [], mappings: [], mappingsReadable: true, mappingsProblem: null, errors: [],
  };
  let search = { responses: [], socketFailed: true, errors: [] };
  const gatewayDescriptions = { read: 0, failed: 0 };
  try {
    search = await ssdpSearch(localIp, gatewayIp);
    result.errors.push(...search.errors);
    result.gatewayAnswered = Boolean(gatewayIp) && search.responses.some((r) => r.from === gatewayIp);

    // Only follow LOCATIONs on the router or the device that answered; prefer the router's.
    const refused = [];
    const candidates = search.responses
      .filter((r) => {
        const verdict = locationAllowed(r.location, { gatewayIp, from: r.from });
        if (!verdict.ok) {
          refused.push(`${r.from}: ${verdict.reason}`);
          if (r.from === gatewayIp) gatewayDescriptions.failed++; // the router's own description stays unread
        }
        return verdict.ok;
      })
      .sort((a, b) => Number(b.from === gatewayIp) - Number(a.from === gatewayIp) || Number(IGD_HINT.test(b.st)) - Number(IGD_HINT.test(a.st)));
    if (refused.length) {
      result.errors.push(`Ignored ${refused.length} UPnP description address${refused.length === 1 ? '' : 'es'} that did not point back at the answering device on the local network (${refused.slice(0, 3).join('; ')}${refused.length > 3 ? '; ...' : ''}).`);
    }

    const MAX_FETCH = 12;
    // Router descriptions beyond the fetch limit stay unread, so they cannot support a "no IGD" verdict.
    gatewayDescriptions.failed += candidates.slice(MAX_FETCH).filter((c) => c.from === gatewayIp).length;
    for (const c of candidates.slice(0, MAX_FETCH)) {
      const desc = await httpRequest(c.location, { timeout: 3000, privateOnly: true, maxBytes: MAX_BODY });
      const fromGw = c.from === gatewayIp;
      if (desc.truncated) {
        result.errors.push(`The UPnP description at ${c.location} is larger than ${MAX_BODY / 1024} KB and was not read.`);
        if (fromGw) gatewayDescriptions.failed++;
        continue;
      }
      if (desc.status !== 200) {
        if (fromGw) gatewayDescriptions.failed++;
        continue;
      }
      if (fromGw) gatewayDescriptions.read++;
      if (!/InternetGatewayDevice/i.test(desc.body)) continue;
      const services = findWanServices(desc.body, c.location);
      result.found = true;
      result.location = c.location;
      result.igdHost = c.from;
      result.igdIsRouter = Boolean(gatewayIp) && c.from === gatewayIp;
      result.server = c.server || null;
      result.friendlyName = xmlTag(desc.body, 'friendlyName');
      result.manufacturer = xmlTag(desc.body, 'manufacturer');
      result.modelName = xmlTag(desc.body, 'modelName');
      result.services = services.map((s) => s.type);
      if (!services.length) {
        result.mappingsReadable = false;
        result.mappingsProblem = 'the router did not describe a WAN connection service on its own address';
      }
      const seenMap = new Set();
      let anyReadable = false;
      for (const s of services) {
        const ext = await soap(s, 'GetExternalIPAddress');
        if (ext.status === 200 && !result.externalIp) result.externalIp = xmlTag(ext.body, 'NewExternalIPAddress') || null;
        const maps = await listMappings(s);
        // WANIPConnection and WANPPPConnection often share one table; list each mapping once.
        for (const m of maps.mappings) {
          const key = `${m.protocol}|${m.externalPort}|${m.remoteHost}`;
          if (seenMap.has(key)) continue;
          seenMap.add(key);
          result.mappings.push(m);
        }
        if (maps.readable) anyReadable = true;
        else if (!result.mappingsProblem) result.mappingsProblem = maps.problem;
        if (maps.incomplete) {
          result.mappingsIncomplete = true;
          result.errors.push(`UPnP port-mapping list: ${maps.problem}.`);
        }
      }
      if (services.length) result.mappingsReadable = anyReadable;
      if (anyReadable) result.mappingsProblem = null;
      break;
    }
  } catch (err) {
    result.errors.push(`UPnP check failed: ${errMsg(err)}`);
    if (!result.found) {
      result.outcome = 'unknown';
      result.unknownReason = `The UPnP check stopped with an error (${errMsg(err)}).`;
      return result;
    }
  }
  const verdict = classifyUpnp({
    socketFailed: search.socketFailed,
    responses: search.responses,
    gatewayIp,
    igdFound: result.found,
    gatewayDescriptions,
    sendErrors: search.errors,
  });
  result.outcome = verdict.outcome;
  result.unknownReason = verdict.reason;
  if (result.found && !result.igdIsRouter) {
    // The IGD belongs to another device; say separately what is known about the router itself.
    const router = classifyUpnp({ socketFailed: search.socketFailed, responses: search.responses, gatewayIp, igdFound: false, gatewayDescriptions, sendErrors: search.errors });
    result.routerReason = router.outcome === 'no-igd'
      ? 'it answered the UPnP search and offers no port-opening service.'
      : router.reason;
  }
  return result;
}

module.exports = {
  upnpStatus,
  ssdpSearch,
  _internal: { findWanServices, parseHeaders, locationAllowed, isValidServiceType, classifyUpnp, mappingFromEntry, MAX_BODY, MAX_RESPONSES },
};
