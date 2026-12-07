"""Builds grafana/dashboards/lensmon-overview.json. Run: python3 infra/monitoring/grafana/build-dashboard.py"""
import json, pathlib

DS = {"type": "prometheus", "uid": "prometheus"}
panels, y = [], 0
pid = 0

def nid():
    global pid; pid += 1; return pid

def row(title):
    global y
    panels.append({"type": "row", "title": title, "id": nid(), "collapsed": False, "gridPos": {"h": 1, "w": 24, "x": 0, "y": y}})
    y += 1

def ts(title, targets, x, w=8, h=8, unit="short", desc="", soft_max=None):
    defaults = {"unit": unit, "min": 0 if unit == "percentunit" else None,
                "custom": {"lineWidth": 2, "fillOpacity": 0, "showPoints": "never", **({"axisSoftMax": soft_max} if soft_max is not None else {})}}
    return {"type": "timeseries", "title": title, "id": nid(), "datasource": DS, "description": desc,
            "gridPos": {"h": h, "w": w, "x": x, "y": y},
            "fieldConfig": {"defaults": {k: v for k, v in defaults.items() if v is not None}, "overrides": []},
            "options": {"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi", "sort": "desc"}},
            "targets": [{"refId": chr(65 + i), "expr": e, "legendFormat": l, "datasource": DS} for i, (e, l) in enumerate(targets)]}

def stat(title, expr, x, w=4, h=4, unit="short", steps=None, desc="", legend=""):
    return {"type": "stat", "title": title, "id": nid(), "datasource": DS, "description": desc,
            "gridPos": {"h": h, "w": w, "x": x, "y": y},
            "fieldConfig": {"defaults": {"unit": unit, "thresholds": {"mode": "absolute", "steps": steps or [{"color": "text", "value": None}]}}, "overrides": []},
            "options": {"reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False}, "colorMode": "value", "graphMode": "none", "textMode": "auto"},
            "targets": [{"refId": "A", "expr": expr, "legendFormat": legend, "datasource": DS}]}

GOOD_BAD = lambda bad: [{"color": "green", "value": None}, {"color": "red", "value": bad}]
UP = [{"color": "red", "value": None}, {"color": "green", "value": 1}]

row("Service health")
panels += [
    stat("Site reachable (outside-in)", 'min(probe_success{job="blackbox-https"})', 0, steps=UP, desc="Blackbox probe of https://<domain>/api/health"),
    stat("API up", 'min(up{job="lensmon-api"})', 4, steps=UP),
    stat("Worker up", 'min(up{job="lensmon-worker"})', 8, steps=UP),
    stat("AI service up", 'min(up{job="lensmon-ai"})', 12, steps=UP),
    stat("TLS certificate expires in", 'min(probe_ssl_earliest_cert_expiry{job="blackbox-https"}) - time()', 16, unit="s",
         steps=[{"color": "red", "value": None}, {"color": "orange", "value": 14 * 86400}, {"color": "green", "value": 30 * 86400}]),
    stat("Firing alerts", 'count(ALERTS{alertstate="firing"}) or vector(0)', 20, steps=GOOD_BAD(1)),
]
y += 4

row("API traffic")
panels += [
    ts("Requests per second by status", [('sum by (status_class) (rate(lensmon_http_requests_total[5m]))', "{{status_class}}")], 0, unit="reqps"),
    ts("Server error ratio (5xx)", [('(sum(rate(lensmon_http_requests_total{status_class="5xx"}[5m])) or vector(0)) / clamp_min(sum(rate(lensmon_http_requests_total[5m])), 1e-9)', "5xx share")], 8, unit="percentunit",
       desc="Alert above 2% for 10 minutes", soft_max=0.05),
    ts("Latency", [(f'histogram_quantile({q}, sum by (le) (rate(lensmon_http_request_duration_seconds_bucket[5m])))', f"p{int(q*100)}") for q in (0.5, 0.95, 0.99)], 16, unit="s"),
]
y += 8
panels += [
    {"type": "table", "title": "Slowest routes (p95, last 1 h)", "id": nid(), "datasource": DS, "gridPos": {"h": 9, "w": 12, "x": 0, "y": y},
     "targets": [{"refId": "A", "datasource": DS, "format": "table", "instant": True,
                  "expr": 'topk(10, histogram_quantile(0.95, sum by (le, method, route) (rate(lensmon_http_request_duration_seconds_bucket[1h]))))'}],
     "fieldConfig": {"defaults": {"unit": "s"}, "overrides": []},
     "transformations": [{"id": "organize", "options": {"excludeByName": {"Time": True}, "renameByName": {"Value": "p95"}}}]},
    ts("Database pool", [('sum by (state) (lensmon_db_pool_connections)', "{{state}}")], 12, w=6, h=9),
    ts("Event loop lag p99", [('lensmon_nodejs_eventloop_lag_p99_seconds', "{{service}}")], 18, w=6, h=9, unit="s"),
]
y += 9

row("Background jobs")
panels += [
    ts("Queue backlog (waiting)", [('lensmon_queue_jobs{state="waiting"}', "{{queue}}")], 0),
    ts("Failed jobs (30 min)", [('sum by (queue) (increase(lensmon_jobs_total{result="failed"}[30m]))', "{{queue}}"), ('sum(increase(lensmon_jobs_total{result="failed"}[30m])) or vector(0)', "all queues")], 8),
    ts("Time since last successful job", [('time() - lensmon_job_last_success_timestamp_seconds', "{{queue}}")], 16, unit="s",
       desc="Health, notifications and billing run every 15-60 s; reports every 10 min; privacy hourly"),
]
y += 8

row("Product")
panels += [
    stat("Cameras online", 'sum(lensmon_cameras{status="online"}) or vector(0)', 0, steps=[{"color": "green", "value": None}]),
    stat("Cameras offline / failing", 'sum(lensmon_cameras{status=~"offline|unstable|auth_failed|error"}) or vector(0)', 4, steps=GOOD_BAD(1)),
    stat("AI cameras not analysed (5 min)", 'lensmon_ai_cameras_stale', 8, steps=GOOD_BAD(1)),
    stat("Open alerts", 'lensmon_alerts_open', 12),
    stat("Emails failed / waiting", 'sum(lensmon_email_queue) or vector(0)', 16, steps=[{"color": "green", "value": None}, {"color": "orange", "value": 50}, {"color": "red", "value": 200}]),
    stat("Webhook failures (24 h)", 'lensmon_webhooks_failed_24h', 20, steps=GOOD_BAD(1)),
]
y += 4
panels += [
    ts("Cameras by status", [('lensmon_cameras', "{{status}}")], 0),
    ts("Subscriptions by status", [('lensmon_subscriptions', "{{status}}")], 8),
    ts("AI analysis rate (frames/s, all cameras)", [('sum(lensmon_ai_camera_fps)', "frames/s"), ('lensmon_ai_event_queue', "event queue")], 16),
]
y += 8
panels += [
    stat("Urgent / high open tickets", 'sum(lensmon_support_tickets_open{priority=~"urgent|high"}) or vector(0)', 0, w=6, steps=GOOD_BAD(1)),
    stat("Object deletions waiting", 'lensmon_storage_deletions_waiting', 6, w=6),
    stat("Object deletions failing", 'lensmon_storage_deletions_failing', 12, w=6, steps=GOOD_BAD(1)),
    stat("Active companies", 'lensmon_tenants{status="active"}', 18, w=6),
]
y += 4

row("Host and processes")
panels += [
    ts("Host CPU busy", [('1 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m]))', "CPU")], 0, unit="percentunit", soft_max=1),
    ts("Disk free", [('node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay"}', "{{mountpoint}}")], 8, unit="percentunit", soft_max=1),
    ts("Process memory (RSS)", [('lensmon_process_resident_memory_bytes', "{{service}}")], 16, unit="bytes"),
]
y += 8

dash = {"uid": "lensmon-overview", "title": "Lensmon AI: platform overview", "tags": ["lensmon"], "timezone": "browser",
        "schemaVersion": 41, "version": 1, "refresh": "1m", "time": {"from": "now-6h", "to": "now"}, "panels": panels,
        "templating": {"list": []}, "annotations": {"list": []}, "editable": False}
out = pathlib.Path(__file__).parent / "dashboards" / "lensmon-overview.json"
out.write_text(json.dumps(dash, indent=1) + "\n")
print(out, len(panels), "panels")
