import { loadConfig } from '../config/loader.js';

export interface UiCommandOptions {
  port?: number;
  host?: string;
  configPath?: string;
}

export async function runUiCommand(options: UiCommandOptions = {}): Promise<void> {
  const { config, configPath } = await loadConfig(process.cwd(), options.configPath);
  const port = options.port ?? config.ui.port;
  const host = options.host ?? config.ui.host;

  // Lazy-load the HTTP server so hot-path hook commands never pay its import cost
  const { startDashboardServer } = await import('../server/app.js');
  await startDashboardServer({
    host,
    port,
    configPath: configPath ?? undefined,
    cwd: process.cwd(),
  });
}
