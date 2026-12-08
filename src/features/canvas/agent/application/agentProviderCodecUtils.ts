export class AgentModelProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentModelProtocolError';
  }
}
