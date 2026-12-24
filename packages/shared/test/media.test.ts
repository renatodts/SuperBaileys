import type { S3Client } from '@aws-sdk/client-s3';
import { expect, it } from 'vitest';
import { deleteFilesUnder } from '../src/media.js';

// 93-privacy criterion 31: the files of a workspace that is erased, all pages of them, and nobody else's.

const ID = '0b6f1f5e-7c1d-4b36-9a55-0d6a1c2f3e4a';

it('deletes every object under the prefix, page after page', async () => {
  const keys = new Set([
    ...Array.from({ length: 45 }, (_, i) => `media/${ID}/${ID}/${i}`),
    'media/other/1',
  ]);
  const s3 = {
    send: async (cmd: {
      constructor: { name: string };
      input: { Prefix: string; Key: string };
    }) => {
      if (cmd.constructor.name === 'DeleteObjectCommand') return void keys.delete(cmd.input.Key);
      const found = [...keys].filter((k) => k.startsWith(cmd.input.Prefix)).slice(0, 30);
      return { Contents: found.map((Key) => ({ Key })) };
    },
  } as unknown as S3Client;
  expect(await deleteFilesUnder(s3, 'b', `media/${ID}/${ID}/`)).toBe(45);
  expect([...keys]).toEqual(['media/other/1']);
  for (const prefix of ['', 'media/', `media/${ID}/`])
    await expect(deleteFilesUnder(s3, 'b', prefix)).rejects.toThrow('invalid prefix');
});
