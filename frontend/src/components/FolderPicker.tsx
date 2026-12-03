import { useRef, type ReactNode } from 'react';
import { readFolder, type PickedFolder } from '@/api/files';

/**
 * A hidden <input webkitdirectory>. A cancelled selection delivers no files,
 * so onPick never fires and the prior screen stays as it was.
 */
export function useFolderPicker(onPick: (picked: PickedFolder) => void): { open: () => void; input: ReactNode } {
  const ref = useRef<HTMLInputElement>(null);
  const input = (
    <input
      ref={ref}
      type="file"
      multiple
      hidden
      data-testid="folder-input"
      aria-hidden="true"
      tabIndex={-1}
      {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      onChange={async (e) => {
        const picked = e.target.files ? await readFolder(e.target.files) : null;
        e.target.value = '';
        if (picked) onPick(picked);
      }}
    />
  );
  return { open: () => ref.current?.click(), input };
}
