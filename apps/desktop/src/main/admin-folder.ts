import { join } from 'node:path';

/** Where the service for administrator windows is installed; see apps/desktop/service/input.c. */
export const ADMIN_FOLDER = join(process.env['ProgramW6432'] ?? process.env['ProgramFiles'] ?? '', 'LRemote Input');
