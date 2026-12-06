// asc-api.mjs の証明書の絞り込みのテスト（#1823）
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectCertificatesToRevoke, serialsFromPem } from "./asc-api.mjs";

const dir = mkdtempSync(join(tmpdir(), "asc-test-"));
function makeCert(name, serialHex, days) {
  const key = join(dir, `${name}.key`);
  const crt = join(dir, `${name}.crt`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-subj", "/CN=t", "-days", "30", "-set_serial", `0x${serialHex}`], { stdio: "ignore" });
  return crt;
}
// validFrom は openssl が「今」で作るため、経過時間は now をずらして表現する
const certA = makeCert("a", "AA11", 30);
const certB = makeCert("b", "BB22", 30);
const pemA = readFileSync(certA, "utf8");
const pemB = readFileSync(certB, "utf8");
const derB64 = (pem) => pem.replace(/-----[A-Z ]+-----|\s/g, "");

const mk = (id, pem, over = {}) => ({
  id,
  attributes: { certificateType: "DEVELOPMENT", displayName: "Created via API", certificateContent: derB64(pem), ...over },
});
const certs = [mk("A", pemA), mk("B", pemB), mk("MAC", pemA, { displayName: "Mac Xcode" }), mk("DIST", pemA, { certificateType: "DISTRIBUTION" })];
const ids = (l) => l.map((c) => c.id).sort();

test("serialsFromPem は複数のPEMからシリアルを読む", () => {
  const s = serialsFromPem(pemA + pemB);
  assert.deepEqual([...s].sort(), ["AA11", "BB22"]);
  assert.equal(serialsFromPem("").size, 0);
});

test("条件なしなら API作成の Development 証明書をすべて選ぶ（従来どおり）", () => {
  assert.deepEqual(ids(selectCertificatesToRevoke(certs)), ["A", "B"]);
});

test("min-age: 発行から指定の分数たっていないものは選ばない", () => {
  const now = Date.now();
  assert.deepEqual(ids(selectCertificatesToRevoke(certs, { minAgeMinutes: 120, now })), []);
  assert.deepEqual(ids(selectCertificatesToRevoke(certs, { minAgeMinutes: 120, now: now + 121 * 60_000 })), ["A", "B"]);
});

test("keychain-pem: キーチェーンのシリアルに一致するものだけ選ぶ", () => {
  assert.deepEqual(ids(selectCertificatesToRevoke(certs, { keychainSerials: serialsFromPem(pemA) })), ["A"]);
});

test("keychain-pem が空なら何も選ばない（全部消す側に倒さない）", () => {
  assert.deepEqual(selectCertificatesToRevoke(certs, { keychainSerials: new Set() }), []);
});

test("条件指定ありで内容が読めない証明書は選ばない", () => {
  const broken = [mk("X", pemA, { certificateContent: "zzz" })];
  assert.deepEqual(selectCertificatesToRevoke(broken, { minAgeMinutes: 0 }), []);
});

test("min-age と keychain-pem は両方満たすものだけ", () => {
  const now = Date.now() + 121 * 60_000;
  assert.deepEqual(ids(selectCertificatesToRevoke(certs, { minAgeMinutes: 120, keychainSerials: serialsFromPem(pemB), now })), ["B"]);
});
