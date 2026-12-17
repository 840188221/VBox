import type { Buffer } from './crypto'

export interface HttpResult {
  status: number
  body: Buffer
  headers: Record<string, string>
  cookies: Record<string, string>
  retry_after?: number
  location?: string
}

export type HttpFn = (
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: Uint8Array | null,
  timeoutMs?: number,
) => Promise<HttpResult>

export interface DeviceIds {
  deviceID: string
  installID: string
  cdid: string
}

export interface AnonymousDevice {
  deviceID: string
  installID: string
  cdid: string
  openudid: string
  cookies: Record<string, string>
}

export interface LocalDeviceSeed {
  cdid: string
  clientudid: string
  openudid: string
  created: number
}

export interface PlaybackOption {
  URL: string
  Key: string | null
  Codec: string
  Width: number
  Height: number
  Quality: string
  Duration: number
}

export interface ResolveInput {
  vid: string
  codec_mode?: string
  content_type?: string
}

export type ResolveResult =
  | { options: PlaybackOption[] }
  | { error_code: string; error_stage: string }
