import { expect, test } from "vitest";
import { createGroupList } from "./groups.ts";
import { fakeClient, rpcError } from "./test-support.ts";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("the groups are read when the list starts, in position order", async () => {
  const fake = fakeClient();
  fake.raw.listGroups.mockResolvedValueOnce({
    groups: [
      { id: "g2", name: "Ideas", position: 1 },
      { id: "g1", name: "Work", position: 0 },
    ],
  });
  const list = createGroupList(fake.client);
  expect(list.getSnapshot()).toEqual({ available: false, groups: [] });
  list.start();
  await tick();
  expect(list.getSnapshot().available).toBe(true);
  expect(list.getSnapshot().groups.map((group) => group.id)).toEqual(["g1", "g2"]);
});

test("group.changed replaces the whole list", async () => {
  const fake = fakeClient();
  const list = createGroupList(fake.client);
  list.start();
  await tick();
  fake.emitGroups({ groups: [{ id: "g1", name: "Work", position: 0 }] });
  expect(list.getSnapshot().groups.map((group) => group.name)).toEqual(["Work"]);
  fake.emitGroups({ groups: [] });
  expect(list.getSnapshot().groups).toEqual([]);
  expect(list.getSnapshot().available).toBe(true);
});

test("an older daemon has no group.list: the groups are not available", async () => {
  const fake = fakeClient();
  fake.raw.listGroups.mockRejectedValueOnce(rpcError(-32601, "method not found"));
  const list = createGroupList(fake.client);
  list.start();
  await tick();
  expect(list.getSnapshot()).toEqual({ available: false, groups: [] });
});

test("the groups are read again when the link comes back, and not after stop", async () => {
  const fake = fakeClient();
  const list = createGroupList(fake.client);
  list.start();
  await tick();
  fake.setState({ status: "connected" } as never);
  await tick();
  expect(fake.raw.listGroups).toHaveBeenCalledTimes(2);
  list.stop();
  fake.setState({ status: "connected" } as never);
  fake.emitGroups({ groups: [{ id: "g9", name: "Late", position: 0 }] });
  expect(list.getSnapshot().groups).toEqual([]);
});
