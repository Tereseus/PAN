// What is wrong with his computers (the owner, Dec 9 2026: a health check on every computer with ΠAN, drives, memory,
// processor, everything). Each ΠAN client sends `health` with its heartbeat (pan-client/health.js; on Windows
// read by a SYSTEM task with admin rights). healthProblems() turns one reading into plain problems; every 30
// minutes checkHealth() raises an alert for each problem not alerted on in the last 7 days.

const DAY = 86_400_000;

/** Pure: plain problems in one computer's health reading ([] = nothing wrong found). */
export function healthProblems(h, now = Date.now()) {
  if (!h || typeof h !== 'object') return [];
  const out = [];
  const add = (key, severity, text) => out.push({ key, severity, text });
  const at = Date.parse(h.at || '');
  if (Number.isFinite(at) && now - at > 2 * DAY) add('stale', 'warning', `its health reading is ${Math.round((now - at) / DAY)} days old (the health task is not running)`);
  for (const d of h.disks || []) {
    const n = d.name || d.model || d.dev || 'a drive';
    if (h.os === 'windows' && d.health && d.health !== 'Healthy') add(`disk:${n}:health`, 'critical', `drive ${n} reports ${d.health}`);
    if (d.failing) add(`disk:${n}:failing`, 'critical', `drive ${n} says it is failing`);
    if (d.critical_warning && d.critical_warning !== '0' && d.critical_warning !== '[]') add(`disk:${n}:warn`, 'critical', `drive ${n} raised a critical warning (${d.critical_warning})`);
    if (Number(d.bad_sectors) > 0) add(`disk:${n}:bad`, 'critical', `drive ${n} has ${d.bad_sectors} bad sectors`);
    if (Number(d.read_errors) > 0 || Number(d.write_errors) > 0) add(`disk:${n}:errors`, 'critical', `drive ${n} had errors it could not correct`);
    if (Number(d.wear_pct) >= 80) add(`disk:${n}:wear`, Number(d.wear_pct) >= 95 ? 'critical' : 'warning', `drive ${n} is ${d.wear_pct}% worn`);
    if (Number(d.temp_c) >= 70) add(`disk:${n}:hot`, 'warning', `drive ${n} is at ${d.temp_c} C`);
    if (d.selftest && !/success|inprogress|in_progress|^-?$/i.test(d.selftest)) add(`disk:${n}:selftest`, 'warning', `drive ${n}'s self test: ${d.selftest}`);
  }
  for (const v of h.volumes || []) {
    if (v.size_gb > 20 && (v.free_gb < 10 || v.free_gb / v.size_gb < 0.05)) add(`vol:${v.letter}:full`, 'warning', `drive ${v.letter}: has only ${v.free_gb} GB free of ${v.size_gb}`);
  }
  if (Number(h.hardware_errors_7d) > 0) add('whea', 'critical', `${h.hardware_errors_7d} hardware errors this week (processor, memory or a slot)${h.hardware_error_last?.text ? `: ${h.hardware_error_last.text}` : ''}`);
  if (Number(h.bluescreens_7d) > 0) add('bsod', 'critical', `${h.bluescreens_7d} blue screen crash(es) this week`);
  if (Number(h.unexpected_restarts_7d) >= 3) add('restarts', 'warning', `${h.unexpected_restarts_7d} unexpected restarts or power losses this week`);
  if (Number(h.disk_errors_7d) > 0) add('diskerr', 'warning', `${h.disk_errors_7d} drive errors in the system log this week${h.disk_error_last?.text ? `: ${h.disk_error_last.text}` : ''}`);
  const k = h.kernel_7d || {};
  if (k.memory_errors) add('mem', 'critical', `${k.memory_errors} memory errors this week`);
  if (k.cpu_machine_checks) add('mce', 'critical', `${k.cpu_machine_checks} processor machine-check errors this week`);
  if (k.disk_errors) add('kdisk', 'warning', `${k.disk_errors} drive errors in the kernel log this week`);
  if (k.gpu_errors >= 3) add('xid', 'warning', `${k.gpu_errors} graphics card errors (Xid) this week`);
  for (const g of h.gpus || []) {
    if (Number(g.temp_c) >= 90) add(`gpu:${g.name}:hot`, 'warning', `${g.name} is at ${g.temp_c} C`);
    if (Number(g.ecc_uncorrected) > 0) add(`gpu:${g.name}:ecc`, 'critical', `${g.name} has ${g.ecc_uncorrected} memory errors`);
  }
  if (Number(h.cpu_temp_c) >= 95) add('cpuhot', 'warning', `the processor is at ${h.cpu_temp_c} C`);
  return out;
}

/** Every 30 minutes: an alert for each new problem on a connected ΠAN computer (once a week per problem). */
export function startHealthCheck({ every = 30 * 60_000 } = {}) {
  const tick = async () => {
    try {
      const [{ clientsNow }, { get, run }, { createAlert }] = await Promise.all([import('./computer-use.js'), import('./db.js'), import('./routes/dashboard.js')]);
      let seen = {}; try { seen = JSON.parse(get(`SELECT value FROM settings WHERE key = 'health_alerted'`)?.value || '{}') || {}; } catch {}
      const now = Date.now(); let changed = false;
      for (const c of await clientsNow()) {
        for (const p of healthProblems(c.health)) {
          const key = `${c.device_id}|${p.key}`;
          if (seen[key] && now - seen[key] < 7 * DAY) continue;
          createAlert({ alert_type: 'computer_health', severity: p.severity, title: `${c.name || c.device_id}: ${p.text}`.slice(0, 200), detail: JSON.stringify({ device: c.device_id, problem: p.key }) });
          console.log(`[health] ${c.name || c.device_id}: ${p.text}`);
          seen[key] = now; changed = true;
        }
      }
      if (changed) run(`INSERT OR REPLACE INTO settings (key, value) VALUES ('health_alerted', :v)`, { ':v': JSON.stringify(seen) });
    } catch (e) { console.warn('[health]', e.message); }
  };
  setTimeout(tick, 120_000).unref?.();
  setInterval(tick, every).unref?.();
}
