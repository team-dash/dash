import type { Collection, Document } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { organizationCollection } from "../db.ts";
import { destroyAppDatabase, useFreshAppDatabase, withRawDatabase } from "../test-db.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { TenantAccessError, type TenantCollection } from "./tenant-collection.ts";

interface Row {
  _id: string;
  n: number;
  group?: string;
}

const ONE: OrganizationRef = { id: "1111111111111111", name: "One" };
const TWO: OrganizationRef = { id: "2222222222222222", name: "Two" };

const rowsOf = (organization: OrganizationRef) =>
  runInOrganization(organization, () => organizationCollection<Row>("dashboards"));

let one: TenantCollection<Row>;
let two: TenantCollection<Row>;

/** The two organizations use the same ids with different values. */
const foreign: Row[] = [
  { _id: "a", n: 10, group: "x" },
  { _id: "b", n: 20, group: "x" },
];

beforeEach(async () => {
  await useFreshAppDatabase();
  [one, two] = [await rowsOf(ONE), await rowsOf(TWO)];
  await one.insertMany([
    { _id: "a", n: 1, group: "x" },
    { _id: "b", n: 2, group: "x" },
  ]);
  await two.insertMany(foreign.map((row) => ({ ...row })));
});

afterEach(async () => {
  // Each operation of the first organization leaves the documents of the second one unchanged.
  expect(await two.find().sort({ _id: 1 }).toArray()).toEqual(foreign);
  await destroyAppDatabase();
});

describe("reads", () => {
  it("returns only the documents of the organization, with their usual ids", async () => {
    expect(await one.find({ n: { $gt: 0 } }).sort({ _id: 1 }).toArray()).toEqual([
      { _id: "a", n: 1, group: "x" },
      { _id: "b", n: 2, group: "x" },
    ]);
    expect(await one.findOne({ n: 10 })).toBeNull();
    expect(await one.find({ $or: [{ _id: "a" }, { _id: { $in: ["b"] } }, { n: 10 }] }).toArray()).toHaveLength(2);
    expect(await one.countDocuments()).toBe(2);
    expect((await one.distinct("_id", {})).sort()).toEqual(["a", "b"]);
    expect((await one.distinct("n", {})).sort()).toEqual([1, 2]);
  });

  it("groups only the documents of the organization, and gives no cursor that can add a stage", async () => {
    const pipeline = [
      { $match: { group: "x" } },
      { $sort: { n: -1 } },
      { $group: { _id: "$group", total: { $sum: "$n" }, last: { $first: "$$ROOT" } } },
    ];
    expect(await one.aggregate(pipeline).toArray()).toEqual([{ _id: "x", total: 3, last: { _id: "b", n: 2, group: "x" } }]);
    expect(Object.keys(one.aggregate(pipeline))).toEqual(["toArray"]);
  });
});

describe("writes", () => {
  it("changes and deletes only the documents of the organization", async () => {
    await one.updateMany({}, { $inc: { n: 100 } });
    await one.bulkWrite([
      { updateOne: { filter: { _id: "a" }, update: { $set: { n: 5 } } } },
      { insertOne: { document: { _id: "c", n: 3 } } },
      { deleteOne: { filter: { _id: "b" } } },
    ]);
    expect(await one.findOneAndUpdate({ _id: "a" }, { $inc: { n: 1 } }, { returnDocument: "after" })).toEqual({
      _id: "a",
      n: 6,
      group: "x",
    });
    expect(await one.findOneAndDelete({ n: 3 })).toEqual({ _id: "c", n: 3 });
    expect((await one.deleteMany({})).deletedCount).toBe(1);
  });

  it("writes the organization into the document of an upsert", async () => {
    await one.updateOne({ _id: "new" }, { $set: { n: 7 } }, { upsert: true });
    await one.updateOne({ n: 8 }, { $setOnInsert: { _id: "named" } }, { upsert: true });
    const stored = await withRawDatabase((db) =>
      db.collection<{ _id: string }>("dashboards").find({ _id: /new|named/ }).sort({ n: 1 }).toArray(),
    );
    expect(stored).toEqual([
      { _id: `${ONE.id}:new`, organizationId: ONE.id, n: 7 },
      { _id: `${ONE.id}:named`, organizationId: ONE.id, n: 8 },
    ]);
  });
});

/** Services have correct types. These calls show what an incorrect call or a value from a request can do. */
describe("an operation that could leave the organization", () => {
  const cases: [string, (rows: Collection<Document>) => unknown][] = [
    ["a filter with the organization", (rows) => rows.findOne({ organizationId: TWO.id })],
    ["a nested filter with the organization", (rows) => rows.findOne({ $or: [{ organizationId: TWO.id }] })],
    ["an expression", (rows) => rows.findOne({ $expr: { $eq: ["$organizationId", TWO.id] } })],
    ["JavaScript in a filter", (rows) => rows.findOne({ $where: "true" })],
    ["a pattern for an id", (rows) => rows.findOne({ _id: { $regex: "." } } as object)],
    ["an id that is not text", (rows) => rows.findOne({ _id: /./ } as object)],
    ["an insert for a different organization", (rows) => rows.insertOne({ _id: "z", organizationId: TWO.id } as object)],
    ["an insert with no id", (rows) => rows.insertOne({ n: 1 })],
    ["an update of the organization", (rows) => rows.updateMany({}, { $set: { organizationId: TWO.id } })],
    ["an update that renames a field to the organization", (rows) => rows.updateMany({}, { $rename: { group: "organizationId" } })],
    ["an update that removes the organization", (rows) => rows.updateMany({}, { $unset: { organizationId: "" } })],
    ["an update with a pipeline", (rows) => rows.updateMany({}, [{ $set: { organizationId: TWO.id } }])],
    ["an update in a bulk write", (rows) => rows.bulkWrite([{ updateMany: { filter: {}, update: { $set: { organizationId: TWO.id } } } }])],
    ["a replacement in a bulk write", (rows) => rows.bulkWrite([{ replaceOne: { filter: {}, replacement: { n: 1 } } }])],
    ["a new filter on a cursor", (rows) => rows.find().filter({})],
    ["a copy of a cursor", (rows) => rows.find().clone()],
    ["an aggregation with no first filter", (rows) => rows.aggregate([{ $group: { _id: null } }])],
    ["an aggregation that joins", (rows) => rows.aggregate([{ $match: {} }, { $lookup: { from: "dashboards", pipeline: [], as: "all" } }])],
    ["an aggregation that writes", (rows) => rows.aggregate([{ $match: {} }, { $out: "dashboards" }])],
    ["a list of the organizations", (rows) => rows.distinct("organizationId", {})],
  ];

  it.each(cases)("refuses %s", async (_name, run) => {
    await expect((async () => run(one as unknown as Collection<Document>))()).rejects.toBeInstanceOf(TenantAccessError);
    expect(await one.find().sort({ _id: 1 }).toArray()).toMatchObject([{ _id: "a", n: 1 }, { _id: "b", n: 2 }]);
  });
});
