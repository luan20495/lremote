import type { AskDoor } from '@lremote/core';

export interface DoorCalls {
  /** null: switched off, or the router does not play along. */
  openDoor(mine: { address: string; port: number }[]): Promise<{ address: string; port: number; inner: number } | null>;
  closeDoor(inner: number): Promise<void>;
}
export const doorOf = (calls: DoorCalls): AskDoor => async (mine) => {
  const d = await calls.openDoor(mine);
  return d && { address: d.address, port: d.port, close: () => void calls.closeDoor(d.inner).catch(() => undefined) };
};
