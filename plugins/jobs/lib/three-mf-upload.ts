import type { ThreeMFHandle } from '../../shared/3mf-parser/types';
import type { FileRef } from '../../shared/file-table/file-ops';

/** The inspector needs only the two printer operations used by a plate. */
export interface PlateFileOps {
  upload(root: string, dir: string, file: File): Promise<void>;
  startPrint(ref: FileRef): Promise<void>;
}

/**
 * Extract, upload and optionally print one plate without dispatching a later step after cancellation.
 * @param handle Open 3MF archive.
 * @param plateId Selected plate identifier.
 * @param print Whether to start the uploaded G-code.
 * @param ops Operations already pinned to the originating printer.
 * @param signal Host cancellation signal.
 * @param onStart Called just before starting print so the UI can report the correct failure stage.
 * @returns Whether every requested step completed.
 */
export async function uploadThreeMFPlate(
  handle: ThreeMFHandle, plateId: number, print: boolean, ops: PlateFileOps,
  signal?: AbortSignal | null, onStart?: () => void,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const blob = await handle.plateGcode(plateId);
  if (signal?.aborted) return false;
  const filename = `${handle.inspection.vendor}_plate${plateId}.gcode`;
  await ops.upload('gcodes', '', new File([blob], filename, { type: 'application/octet-stream' }));
  if (signal?.aborted) return false;
  if (print) {
    onStart?.();
    await ops.startPrint({ root: 'gcodes', path: filename, isDir: false });
  }
  return true;
}
