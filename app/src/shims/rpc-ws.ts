// Old rpc-websockets deep import was a factory: (address, options) => browser WebSocket.
export default function createRpc(address: string, options?: { protocols?: string | string[] }) {
  return new window.WebSocket(address, options?.protocols);
}
