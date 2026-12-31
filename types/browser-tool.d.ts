declare module '@openliri/tool-browser/PlaywrightDriver' {
  export interface BrowserDriverResult {
    success: boolean;
    action: string;
    url?: string;
    title?: string;
    content?: string;
    screenshot?: Buffer;
    tabs?: unknown[];
    error?: string;
    failureKind?: string;
    durationMs?: number;
  }
  export function getBrowserSessionDriver(sessionId: string): {
    execute(action: Record<string, unknown>): Promise<BrowserDriverResult>;
  };
}
declare module '@openliri/tool-browser' {
  export class BrowserTool {
    constructor(driverProvider?: unknown);
    execute(input: unknown, context: unknown): Promise<unknown>;
  }
  export class BrowserVisionTool {
    constructor(driverProvider?: unknown);
    execute(input: unknown, context: unknown): Promise<unknown>;
  }
}
