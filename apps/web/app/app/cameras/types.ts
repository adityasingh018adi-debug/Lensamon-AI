export type Template = { id: string; label: string; defaultPort: number; main: string; sub: string | null; note?: string };
export type EdgeDeviceOpt = { id: string; name: string; branch_id: string; status: string; last_seen_at: string | null };
export type Meta = {
  templates: Template[];
  branches: { id: string; name: string }[];
  edgeDevices: EdgeDeviceOpt[];
  usage: { used: number; limit: number; subscriptionStatus: string | null };
  liveVideoAvailable: boolean;
};

export type Camera = {
  id: string; name: string; branch_id: string; branch_name: string; location: string | null; status: string; stream_status: string;
  resolution: string | null; fps: number | null; video_codec: string | null; last_connected_at: string | null; last_health_check_at: string | null;
  last_error_code: string | null; last_error_message: string | null; ai_enabled: boolean; tags: string[]; created_at: string;
  connection_mode: "direct" | "edge"; has_sub_stream: boolean; is_favourite: boolean;
  // Present only for users who can manage cameras:
  manufacturer?: string | null; model?: string | null; protocol?: "rtsp" | "onvif" | "nvr_channel"; host?: string | null; rtsp_port?: number | null;
  rtsp_path?: string | null; rtsp_sub_path?: string | null; onvif_port?: number | null; rtsp_transport?: "tcp" | "udp"; vendor_template?: string | null;
  edge_device_id?: string | null; edge_device_name?: string | null; notes?: string | null; has_credentials?: boolean;
};

export type ProbeStep = { step: "address" | "onvif" | "main_stream" | "sub_stream"; ok: boolean; code?: string; message?: string };
export type StreamInfo = { path: string; codec: string | null; width: number | null; height: number | null; fps: number | null; codecSupport: string; latencyMs: number };
export type ProbeReport = {
  ok: boolean; code: string | null; message: string | null; rtspPort: number; steps: ProbeStep[];
  main: StreamInfo | null; sub: StreamInfo | null;
  device: { manufacturer: string | null; model: string | null; firmware: string | null; server: string | null } | null;
  onvifProfiles: { token: string; name: string; encoding: string | null; width: number | null; height: number | null; fps: number | null; streamPath: string | null }[];
  checkedAt: string;
};

export const STEP_LABEL: Record<ProbeStep["step"], string> = {
  address: "Address allowed and found",
  onvif: "ONVIF device discovery",
  main_stream: "Main video stream",
  sub_stream: "Sub-stream (used for the live grid)",
};
