// Real DynamoDB adapter for reservation service (Phase 1 gate, flag OFF).
// Mirrors InMemoryReservationAdapter contract using TransactWriteItems.
import { marshallItem, unmarshallItem } from "./entity-store.js";
export function createDynamoReservationAdapter(sdk, db, tableName) {
  const key = (PK, SK) => ({ PK: { S: PK }, SK: { S: SK } });
  return {
    async get(PK, SK) {
      const out = await db.send(new sdk.GetItemCommand({ TableName: tableName, Key: key(PK, SK), ConsistentRead: true }));
      return out.Item ? unmarshallItem(out.Item) : null;
    },
    async queryIndex(member, date) {
      const items = []; let startKey;
      do {
        const out = await db.send(new sdk.QueryCommand({ TableName: tableName, ConsistentRead: true,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
          ExpressionAttributeValues: { ":pk": { S: `RESRESOURCE#${member}` }, ":sk": { S: date + "#" } },
          ExclusiveStartKey: startKey }));
        for (const raw of out.Items || []) items.push(unmarshallItem(raw));
        startKey = out.LastEvaluatedKey;
      } while (startKey);
      return items;
    },
    async transact(ops) {
      const seen = new Set();
      const TransactItems = ops.map((op) => {
        const k = op.PK + "\n" + op.SK;
        if (seen.has(k)) { const e = new Error("Duplicate item in transaction"); e.code = "TX_DUPLICATE_ITEM"; throw e; }
        seen.add(k);
        if (op.type === "delete") return { Delete: { TableName: tableName, Key: key(op.PK, op.SK) } };
        if (op.type === "bump") return { Update: { TableName: tableName, Key: key(op.PK, op.SK),
          UpdateExpression: "SET version = if_not_exists(version, :z) + :one, updatedAt = :now",
          ConditionExpression: "attribute_not_exists(PK) OR version = :expected",
          ExpressionAttributeValues: { ":z": { N: "0" }, ":one": { N: "1" },
            ":expected": { N: String(op.expected ?? 0) }, ":now": { N: String(op.now ?? Date.now()) } } } };
        const put = { TableName: tableName, Item: marshallItem({ ...op.item, PK: op.PK, SK: op.SK }) };
        if (op.condition === "notExists") put.ConditionExpression = "attribute_not_exists(PK)";
        if (op.condition === "state") {
          const names = { "#state": "state" };
          const values = {};
          const placeholders = op.states.map((s, i) => { values[":s" + i] = { S: s }; return ":s" + i; });
          put.ConditionExpression = `#state IN (${placeholders.join(",")})`;
          if (op.holdValid) { put.ConditionExpression += " AND holdExpiresAt > :now"; values[":now"] = { N: String(op.now) }; }
          put.ExpressionAttributeNames = names; put.ExpressionAttributeValues = values;
        }
        return { Put: put };
      });
      try { await db.send(new sdk.TransactWriteItemsCommand({ TransactItems })); return true; }
      catch (e) {
        if (e?.name === "TransactionCanceledException") {
          const err = new Error("Transaction cancelled"); err.code = "TX_CANCELLED";
          err.reasons = (e.CancellationReasons || []).map(r => r.Code); throw err;
        }
        throw e;
      }
    },
  };
}
