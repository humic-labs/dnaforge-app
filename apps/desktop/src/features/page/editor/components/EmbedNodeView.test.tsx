// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoEmbedRenderer } from './EmbedNodeView';

type EmbedProps = ComponentProps<typeof MemoEmbedRenderer>;

function renderEmbed(data: EmbedProps['data']) {
  const Renderer = vi.fn(() => <div>mock</div>);
  const noop = () => {};
  let props: EmbedProps = {
    Renderer,
    type: 'structure3d',
    refId: 'x',
    data,
    selected: false,
    storedVersion: 1,
    supportedVersion: 1,
    onUpdateAttrs: noop,
    onSelect: noop,
    onBlurToEditor: noop,
    onExpand: noop,
    onRemove: noop,
  };
  const view = render(<MemoEmbedRenderer {...props} />);
  expect(Renderer).toHaveBeenCalledTimes(1);
  function update(changes: Partial<EmbedProps>) {
    props = { ...props, ...changes };
    view.rerender(<MemoEmbedRenderer {...props} />);
  }
  return { Renderer, update, view };
}

describe('MemoEmbedRenderer', () => {
  it('does not re-render when only handler identities change', () => {
    const data = { source: 'pdb', sourceId: '4OO8' };
    const { Renderer, update } = renderEmbed(data);
    update({
      data: { ...data },
      onUpdateAttrs: () => {},
      onSelect: () => {},
      onBlurToEditor: () => {},
      onExpand: () => {},
      onRemove: () => {},
    });
    expect(Renderer).toHaveBeenCalledTimes(1);
  });

  it('re-renders when type, version, refId, or selected change', () => {
    const { Renderer, update } = renderEmbed({ source: 'pdb' });
    update({ selected: true });
    expect(Renderer).toHaveBeenCalledTimes(2);
    update({ refId: 'y' });
    expect(Renderer).toHaveBeenCalledTimes(3);
    update({ type: 'other' });
    expect(Renderer).toHaveBeenCalledTimes(4);
    update({ storedVersion: 2 });
    expect(Renderer).toHaveBeenCalledTimes(5);
    update({ supportedVersion: 2 });
    expect(Renderer).toHaveBeenCalledTimes(6);
  });

  it('displays a replacement renderer when its data is unchanged', () => {
    const { update, view } = renderEmbed({});
    update({ Renderer: () => <div>replacement</div> });
    expect(view.getByText('replacement')).toBeInTheDocument();
  });

  const dataCases = [
    {
      name: 're-renders when data attribute values change',
      before: { source: 'pdb', sourceId: '4OO8' },
      after: { source: 'pdb', sourceId: '6XYZ' },
      renders: 2,
    },
    {
      name: 'detects NaN-vs-null change (JSON.stringify would have masked this)',
      before: { x: NaN },
      after: { x: null },
      renders: 2,
    },
    {
      name: 'treats two NaN values as equal (Object.is(NaN, NaN) is true)',
      before: { x: NaN },
      after: { x: NaN },
      renders: 1,
    },
    {
      name: 'does not re-render when keys are reordered (JSON.stringify would have)',
      before: { a: 1, b: 2 },
      after: { b: 2, a: 1 },
      renders: 1,
    },
    {
      name: 'detects undefined-vs-missing-key change',
      before: { a: 1 },
      after: { a: 1, b: undefined },
      renders: 2,
    },
  ];
  for (const { name, before, after, renders } of dataCases) {
    it(name, () => {
      const { Renderer, update } = renderEmbed(before);
      update({ data: after });
      expect(Renderer).toHaveBeenCalledTimes(renders);
    });
  }
});
