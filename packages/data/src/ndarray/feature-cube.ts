import type { DataFeature } from '../data.js';
import { csvSourceCoverage, planCSVFeatureCube, type CSVCubePlan, type CSVCubePlanOptions, type CSVDocument } from '../csv.js';
import { LazyDataCube } from './chunked.js';
import { createCSVDecoder, type CSVDecoderOptions } from './csv.js';

export { listFeatureVariables, planCSVFeatureCube, type CSVCubePlan, type CSVCubePlanOptions } from '../csv.js';

export interface CSVCubeOptions extends Omit<CSVDecoderOptions, 'variables' | 'document'> {
    /** Already-read documents keyed by chunk id. */
    readonly documents?: ReadonlyMap<string, CSVDocument>;
    readonly fetch?: typeof fetch;
    readonly concurrency?: number;
}

/** Builds a lazy CSV cube from a plan, for example one received from another thread. */
export function createCSVCube(plan: CSVCubePlan, options: CSVCubeOptions): LazyDataCube {
    const decoders = new Map(plan.sources.map(source => [source.id, createCSVDecoder({ ...options, document: options.documents?.get(source.id), variables: plan.chunkVariables[source.id] ?? plan.variables })]));
    return new LazyDataCube({ sources: plan.sources.map(source => csvSourceCoverage(source, options.sampling, plan.chunkVariables[source.id] ?? plan.variables)), variables: plan.variables, concurrency: options.concurrency, fetch: options.fetch,
        decoder: { open: (source, context) => decoders.get(source.id)!.open(source, context) } });
}

export interface CSVFeatureCubeOptions extends CSVCubeOptions, CSVCubePlanOptions {}

/** Builds a lazy CSV cube using inherited metadata. No data is fetched until a read/stream. */
export function createCSVFeatureCube(feature: DataFeature, options: CSVFeatureCubeOptions): LazyDataCube {
    return createCSVCube(planCSVFeatureCube(feature, options), options);
}