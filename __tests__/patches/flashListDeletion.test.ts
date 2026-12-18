import { RecyclerViewManager } from '@shopify/flash-list/dist/recyclerview/RecyclerViewManager';

type Thread = { key: string };

const listProps = (data: Thread[]) => ({
  data,
  keyExtractor: (thread: Thread) => thread.key,
  renderItem: () => null,
});

const measured = (index: number, height: number) => ({ index, dimensions: { width: 400, height } });

test('a deleted row leaves its layout behind instead of passing it to the row below', () => {
  const threads = [{ key: 'removed' }, { key: 'kept' }, { key: 'after' }];
  const manager = new RecyclerViewManager<Thread>(listProps(threads));
  manager.processDataUpdate();
  manager.updateLayoutParams({ width: 400, height: 800 }, 0);
  manager.modifyChildrenLayout([measured(0, 0), measured(1, 150), measured(2, 190)], threads.length);

  const remaining = threads.slice(1);
  manager.updateProps(listProps(remaining));
  manager.processDataUpdate();

  expect(manager.getLayout(0)).toMatchObject({ y: 0, height: 150 });
  expect(manager.getLayout(1)).toMatchObject({ y: 150, height: 190 });
});
