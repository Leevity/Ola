export interface DynamicForwardSpec {
  id: string
  localAddress: '127.0.0.1'
  localPort: number
}

export interface LocalForwardSpec {
  id: string
  localAddress: '127.0.0.1'
  localPort: number
  remoteHost: string
  remotePort: number
}

export interface RemoteForwardSpec {
  id: string
  remoteAddress: '127.0.0.1'
  remotePort: number
  localHost: string
  localPort: number
}
