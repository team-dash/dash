import type { AggregateOptions, AnyBulkWriteOperation, Collection, Document, FindCursor } from "mongodb";

/**
 * The only way to the documents of an organization.
 *
 * All organizations share one database. This layer adds the organization to
 * each read and each write, so a service cannot forget it. An operation that
 * the layer does not know is an error.
 *
 * A stored document has two differences from the document that a service sees:
 *
 * - `organizationId` names the owner. A service never sees or sets it.
 * - `_id` starts with the organization. Two organizations can then use the same id.
 */
type Operation =
  | "aggregate"
  | "find"
  | "findOne"
  | "findOneAndUpdate"
  | "findOneAndDelete"
  | "insertOne"
  | "insertMany"
  | "updateOne"
  | "updateMany"
  | "deleteOne"
  | "deleteMany"
  | "countDocuments"
  | "distinct"
  | "bulkWrite";

export type TenantCollection<T extends Document> = Pick<Collection<T>, Exclude<Operation, "aggregate">> & {
  aggregate<R extends Document>(pipeline: Document[], options?: AggregateOptions): AggregationResult<R>;
};

/** A complete cursor can add a stage such as `$lookup` after the check. */
type AggregationResult<R> = { toArray(): Promise<R[]> };

type Fields = Record<string, unknown>;

const OWNER = "organizationId";
/** The operators that combine complete filters. Each part can contain an `_id`. */
const GROUPS = new Set(["$and", "$or", "$nor"]);
/** The aggregation stages that read only the documents of the first `$match`. A stage such as `$lookup` can read more. */
const STAGES = new Set(["$sort", "$group"]);
/** The operators that compare an `_id` with one value or with a list. */
const ID_OPERATORS = new Set(["$eq", "$ne", "$in", "$nin", "$gt", "$gte", "$lt", "$lte"]);

export class TenantAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantAccessError";
  }
}

function isPlain(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function namesOwner(path: string): boolean {
  return path === OWNER || path.startsWith(`${OWNER}.`);
}

export function tenantCollection<T extends Document>(
  native: Collection<Document>,
  organizationId: string,
): TenantCollection<T> {
  const prefix = `${organizationId}:`;

  function storedId(id: unknown): string {
    if (typeof id !== "string") throw new TenantAccessError("The id of a document must be text");
    return prefix + id;
  }

  function idFilter(value: unknown): unknown {
    if (typeof value === "string") return storedId(value);
    if (!isPlain(value)) throw new TenantAccessError("This filter on an id is not possible");
    return Object.fromEntries(
      Object.entries(value).map(([operator, operand]) => {
        if (!ID_OPERATORS.has(operator)) throw new TenantAccessError(`An id cannot use ${operator}`);
        return [operator, Array.isArray(operand) ? operand.map(storedId) : storedId(operand)];
      }),
    );
  }

  function innerFilter(filter: unknown): Fields {
    if (!isPlain(filter)) throw new TenantAccessError("This filter is not possible");
    return Object.fromEntries(
      Object.entries(filter).map(([key, value]) => {
        if (GROUPS.has(key)) return [key, (value as unknown[]).map(innerFilter)];
        // An operator such as `$expr` can compare any field, so this layer cannot check it.
        if (key.startsWith("$")) throw new TenantAccessError(`A filter cannot use ${key}`);
        if (namesOwner(key)) throw new TenantAccessError("A filter cannot name the organization");
        if (key.startsWith("_id.")) throw new TenantAccessError("An id has no parts");
        return [key, key === "_id" ? idFilter(value) : value];
      }),
    );
  }

  /** The organization is always a condition of its own. An upsert also writes it into the new document. */
  function owned(filter: unknown = {}): Fields {
    return { ...innerFilter(filter), [OWNER]: organizationId };
  }

  function change(update: unknown): Fields {
    // An array is a pipeline. It can read and write any field.
    if (!isPlain(update)) throw new TenantAccessError("This update is not possible");
    return Object.fromEntries(
      Object.entries(update).map(([operator, fields]) => {
        if (!operator.startsWith("$") || !isPlain(fields)) throw new TenantAccessError("This update is not possible");
        const entries = Object.entries(fields).map(([path, value]) => {
          const target = operator === "$rename" ? String(value) : "";
          if (namesOwner(path) || namesOwner(target)) {
            throw new TenantAccessError("An update cannot change the organization");
          }
          if (path !== "_id") return [path, value];
          if (operator !== "$setOnInsert") throw new TenantAccessError("An update cannot change an id");
          return [path, storedId(value)];
        });
        return [operator, Object.fromEntries(entries)];
      }),
    );
  }

  function stored(document: Fields): Fields {
    if (OWNER in document) throw new TenantAccessError("A document cannot name the organization");
    return { ...document, _id: storedId(document._id), [OWNER]: organizationId };
  }

  function visible<D>(document: D): D {
    if (!document) return document;
    const { [OWNER]: _owner, ...rest } = document as Fields;
    if (typeof rest._id === "string" && rest._id.startsWith(prefix)) rest._id = rest._id.slice(prefix.length);
    return rest as D;
  }

  function find(filter: unknown, options: object = {}): FindCursor {
    const cursor = native.find(owned(filter), options).map(visible) as FindCursor;
    // `filter` replaces the condition of the organization.
    const refuse = () => {
      throw new TenantAccessError("A cursor cannot change its filter");
    };
    cursor.filter = refuse;
    // A copy has the first `filter` method again.
    cursor.clone = refuse;
    return cursor;
  }

  function aggregate(pipeline: Fields[], options: object = {}): AggregationResult<Document> {
    const [first, ...rest] = pipeline;
    if (!first?.$match || Object.keys(first).length !== 1) {
      throw new TenantAccessError("An aggregation must start with $match");
    }
    for (const stage of rest) {
      if (!Object.keys(stage).every((name) => STAGES.has(name))) {
        throw new TenantAccessError("This aggregation is not possible");
      }
    }
    // A group can keep one complete document in a field.
    const row = (group: Document) =>
      Object.fromEntries(
        Object.entries(visible(group)).map(([key, value]) => [key, isPlain(value) && OWNER in value ? visible(value) : value]),
      );
    const cursor = native.aggregate([{ $match: owned(first.$match) }, ...rest], options).map(row);
    return { toArray: () => cursor.toArray() };
  }

  function bulkOperation(operation: Fields): AnyBulkWriteOperation {
    const [[name, value] = [], ...rest] = Object.entries(operation) as [string, Fields][];
    if (!value || rest.length > 0) throw new TenantAccessError("This bulk write is not possible");
    if (name === "insertOne") return { insertOne: { document: stored(value.document as Fields) } };
    if (name === "updateOne" || name === "updateMany") {
      return { [name]: { ...value, filter: owned(value.filter), update: change(value.update) } } as AnyBulkWriteOperation;
    }
    if (name === "deleteOne" || name === "deleteMany") {
      return { [name]: { ...value, filter: owned(value.filter) } } as AnyBulkWriteOperation;
    }
    throw new TenantAccessError("This bulk write is not possible");
  }

  const operations: Record<Operation, (...args: never[]) => unknown> = {
    aggregate,
    find,
    findOne: async (filter: unknown, options: object = {}) => visible(await native.findOne(owned(filter), options)),
    findOneAndUpdate: async (filter: unknown, update: unknown, options: object = {}) =>
      visible(await native.findOneAndUpdate(owned(filter), change(update), { ...options, includeResultMetadata: false })),
    findOneAndDelete: async (filter: unknown, options: object = {}) =>
      visible(await native.findOneAndDelete(owned(filter), { ...options, includeResultMetadata: false })),
    insertOne: async (document: Fields, options: object = {}) => {
      const result = await native.insertOne(stored(document), options);
      return { ...result, insertedId: document._id };
    },
    insertMany: async (documents: Fields[], options: object = {}) => {
      const result = await native.insertMany(documents.map(stored), options);
      return { ...result, insertedIds: Object.fromEntries(documents.map(({ _id }, index) => [index, _id])) };
    },
    updateOne: (filter: unknown, update: unknown, options: object = {}) =>
      native.updateOne(owned(filter), change(update), options),
    updateMany: (filter: unknown, update: unknown, options: object = {}) =>
      native.updateMany(owned(filter), change(update), options),
    deleteOne: (filter: unknown, options: object = {}) => native.deleteOne(owned(filter), options),
    deleteMany: (filter: unknown, options: object = {}) => native.deleteMany(owned(filter), options),
    countDocuments: (filter: unknown, options: object = {}) => native.countDocuments(owned(filter), options),
    distinct: async (key: string, filter: unknown, options: object = {}) => {
      if (namesOwner(key)) throw new TenantAccessError("A service cannot read the organization of a document");
      const values = await native.distinct(key, owned(filter), options);
      return key === "_id" ? values.map((value) => String(value).slice(prefix.length)) : values;
    },
    bulkWrite: (list: Fields[], options: object = {}) => native.bulkWrite(list.map(bulkOperation), options),
  };
  return operations as unknown as TenantCollection<T>;
}
