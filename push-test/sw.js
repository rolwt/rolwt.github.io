// Script properties and a console, enough to sign one alert.
function sender() {
  const props = new Map(), logs = [];
  const c = vm.createContext({ Utilities, console: { log: (m) => logs.push(m), warn() {}, error() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => void props.set(k, v) }) } });
  vm.runInContext(code, c);
  return { c, props, logs };
}
const part = (token, i) => JSON.parse(Buffer.from(token.split(".")[i], "base64url"));

test("the key pair is made once and only the public half is logged", () => {
  const { c, props, logs } = sender();
  c.makeAlertKey(); c.makeAlertKey();
  assert.equal(logs.length, 2);
  assert.equal(logs[0], logs[1]);
  assert.equal(logs[0], props.get("ALERT_PUBLIC"));
  assert.match(logs[0], /^B[A-Za-z0-9_-]{86}$/);
  assert.ok(!logs.join().includes(props.get("ALERT_SECRET")));
});

test("an alert request is signed for its push service and carries no content", () => {
  const { c, props } = sender();
  c.makeAlertKey();
  const r = c.alertRequest("https://web.push.apple.com/QabC-1");
  assert.deepEqual([r.url, r.method, r.payload, r.muteHttpExceptions, r.followRedirects, r.timeoutSeconds], ["https://web.push.apple.com/QabC-1", "post", "", true, false, 10]);
  assert.deepEqual([r.headers.TTL, r.headers.Urgency], ["86400", "high"]);
  const [, token, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(r.headers.Authorization);
  assert.equal(k, props.get("ALERT_PUBLIC"));
  assert.deepEqual(part(token, 0), { typ: "JWT", alg: "ES256" });
  const { aud, exp, sub } = part(token, 1), left = exp - Date.now() / 1000;
  assert.deepEqual([aud, sub], ["https://web.push.apple.com", "https://rolwt.github.io/"]);
  assert.ok(left > 43190 && left <= 43200);
  const pub = Buffer.from(k, "base64url");
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(token.split(".").slice(0, 2).join(".")), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(token.split(".")[2], "base64url")));
});

test("a signature is reused until its last hour", () => {
  const { c, props } = sender(), at = "https://fcm.googleapis.com/fcm/send/x", name = "alertToken:https://fcm.googleapis.com";
  c.makeAlertKey();
  const first = c.alertRequest(at).headers.Authorization;
  assert.equal(c.alertRequest(at).headers.Authorization, first);
  props.set(name, JSON.stringify({ token: "old", exp: Math.floor(Date.now() / 1000) + 3000 }));
  assert.ok(!c.alertRequest(at).headers.Authorization.includes("t=old,"));
});
