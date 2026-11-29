import { randomId } from "../server/crypto.ts";
import type {
  DatasetExporter,
  DatasetImporter,
  ExportPreferences,
  ExportPreferenceStore,
  ImportedDataset,
  MergeProposal,
  MergeProposalStore,
} from "./contracts.ts";
import { MergeExecutionError } from "./errors.ts";

/**
 * In-memory dataset, export, and proposal stores.
 * Pull request 142 replaces `DatasetImporter`.
 * Pull request 143 replaces `DatasetExporter` and `ExportPreferenceStore`.
 */

export function createMemoryDatasetImporter(): DatasetImporter {
  const records: ImportedDataset[] = [];
  return {
    async importDataset(input) {
      const dataset: ImportedDataset = {
        id: randomId(),
        name: input.name.trim() || "Merged dataset",
        columns: input.result.schema,
        rowCount: input.result.rowCount,
        truncated: input.truncated,
        sample: input.result.rows.slice(0, 8),
        provenance: input.provenance,
        createdAt: new Date().toISOString(),
      };
      records.unshift(dataset);
      return dataset;
    },
    async listDatasets() {
      return records.slice();
    },
    async getDataset(id) {
      return records.find((dataset) => dataset.id === id) ?? null;
    },
    async removeDataset(id) {
      const index = records.findIndex((dataset) => dataset.id === id);
      if (index >= 0) records.splice(index, 1);
    },
  };
}

export function createMemoryExporter(importer: DatasetImporter): DatasetExporter {
  return {
    async exportDataset(input) {
      const dataset = await importer.getDataset(input.datasetId);
      if (!dataset) throw new MergeExecutionError("Dash could not find the dataset.");
      return {
        datasetId: dataset.id,
        providerId: input.providerId,
        providerLabel: input.providerLabel,
        rowCount: dataset.rowCount,
        exportedAt: new Date().toISOString(),
      };
    },
  };
}

export function createMemoryExportPreferences(
  initial: ExportPreferences = { providerId: null, providerLabel: null, autoExport: false },
): ExportPreferenceStore {
  let current = normalizePreferences(initial);
  return {
    async read() {
      return current;
    },
    async write(next) {
      if (next.autoExport && !next.providerId) {
        throw new MergeExecutionError("Choose a preferred provider before you opt in to auto-export.");
      }
      current = normalizePreferences(next);
      return current;
    },
  };
}

export function createMemoryProposals(): MergeProposalStore {
  const records = new Map<string, MergeProposal>();
  return {
    async save(proposal) {
      records.set(proposal.id, proposal);
    },
    async get(id) {
      return records.get(id) ?? null;
    },
  };
}

function normalizePreferences(value: ExportPreferences): ExportPreferences {
  const providerId = value.providerId?.trim() || null;
  return {
    providerId,
    providerLabel: providerId ? value.providerLabel?.trim() || providerId : null,
    autoExport: Boolean(value.autoExport && providerId),
  };
}
