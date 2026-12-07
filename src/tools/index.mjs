// Core tool set. Shell tools are included only when DC2_ENABLE_SHELL is on.
import { filesystemTools } from './filesystem.mjs';
import { searchTools } from './search.mjs';
import { processTools } from './process.mjs';
import { metaTools } from './meta.mjs';

export function coreTools({ config, version }) {
  return [
    ...filesystemTools,
    ...searchTools,
    ...(config.enableShell && process.platform !== 'win32' ? processTools : []),
    ...metaTools({ version }),
  ];
}
