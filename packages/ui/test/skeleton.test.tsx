import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Bone, Skeleton } from '../src/index';

// 102-loading-skeletons criterion 2: the shapes are out of reach, and what is heard is not inside them
test('a skeleton is announced outside its inert shapes', () => {
  const html = renderToStaticMarkup(
    createElement(Skeleton, { status: true, label: 'Loading replies…' }, createElement(Bone)),
  );
  const [heard, shapes] = html.split('<div');
  expect(heard).toContain('role="status"');
  expect(heard).toContain('Loading replies…');
  expect(shapes).toMatch(/aria-hidden="true"/);
  expect(shapes).toMatch(/inert/);
  expect(shapes).toContain('ui-bone');
});
