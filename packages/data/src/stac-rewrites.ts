import { isRecord } from './document-fields.js';
import type { STACValidationWarning } from './validation.js';
import { MetadataRewriteSession, type MetadataRewrite, type MetadataTransform } from './metadata-rewrites.js';

export type STACMetadataRewrite = MetadataRewrite;

/** Verified repairs for published PREBAS documents; never relax validation for other sources. */
export function rewriteSTACDocument(input: unknown, href: string): { data: unknown; warnings: STACValidationWarning[]; rewrites: STACMetadataRewrite[] } {
    const base = 'https://lake.fmi.fi/hiket-stac/ecosystem-modelling/uh/prebas/';
    const session = new MetadataRewriteSession(href, 'STAC');
    if (!isRecord(input)) return { data: input, warnings: [], rewrites: [] };
    const item = ['prebas-nbe', 'prebas-cstock'].find(id => href === `${base}${id}/${id}.json` && input.id === id && input.type === 'Feature');
    const collection = href === `${base}collection.json` && input.id === 'uh-prebas-data' && input.type === 'Collection';
    if (!item && !collection) return { data: input, warnings: [], rewrites: [] };
    const rules: MetadataTransform<Record<string, unknown>>[] = [{
        asset: '/collection',
        reason: 'The linked PREBAS Collection declares id "uh-prebas-data".',
        matches: data => !!item && data.collection === undefined && Array.isArray(data.links)
            && data.links.some(link => isRecord(link) && link.rel === 'collection' && link.href === '../collection.json'),
        transform: data => { data.collection = 'uh-prebas-data'; return data; },
    }];
    if (collection && Array.isArray(input.links)) {
        input.links.forEach((link, index) => {
            if (!isRecord(link)) return;
            const target = link.rel === 'parent' && link.href === './catalog.json' ? '../../catalog.json'
                : link.rel === 'root' && link.href === './catalog.json' ? '../../../catalog.json'
                : link.rel === 'self' && link.href === './collection.json' ? href : undefined;
            if (!target) return;
            rules.push({
                asset: `/links/${index}/href`,
                reason: 'Repair the PREBAS navigation link using the published catalog hierarchy.',
                matches: () => true,
                transform: data => {
                    if (!Array.isArray(data.links) || !isRecord(data.links[index])) throw new Error('PREBAS navigation rewrite lost its matched link');
                    data.links[index].href = target;
                    return data;
                },
            });
        });
    }
    const oldBounds = [20.6456, 59.8464, 31.5161, 70.1642];
    const publishedNbeGeometry = { type: 'Polygon', coordinates: [[[20.6456, 59.8464], [32, 59.8464], [32, 70.1642], [20.6456, 70.1642], [20.6456, 59.8464]]] };
    rules.push({
        asset: '/bbox',
        reason: 'Enclose the published NBE polygon without changing its coordinates.',
        matches: data => item === 'prebas-nbe' && JSON.stringify(data.bbox) === JSON.stringify(oldBounds)
            && JSON.stringify(data.geometry) === JSON.stringify(publishedNbeGeometry),
        transform: data => { data.bbox = [20.6456, 59.8464, 32, 70.1642]; return data; },
    }, {
        asset: '/assets/areas',
        reason: 'Add the companion areas.xlsx from the same PREBAS Zenodo record (7850309); the published STAC omits this forest-area workbook.',
        matches: data => item === 'prebas-nbe' && isRecord(data.assets) && !Object.hasOwn(data.assets, 'areas')
            && isRecord(data.assets.data) && data.assets.data.href === 'https://zenodo.org/records/7850309/files/NBEave.xlsx?download=1',
        transform: data => {
            if (!isRecord(data.assets)) throw new Error('PREBAS forest-area rewrite lost its matched assets');
            data.assets.areas = {
                href: 'https://zenodo.org/records/7850309/files/areas.xlsx?download=1',
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                title: 'Forest areas',
                description: 'Published forest areas for mainland Finland and its regions, excluding undrained peatlands. Sheet Area_1000ha gives total, mineral-soil and drained-organic-soil areas in thousands of hectares.',
                roles: ['data'],
            };
            return data;
        },
    });
    const data = session.run(input, rules);
    return { data, warnings: session.rewrites.map(rewrite => ({ path: rewrite.asset, message: `${rewrite.message}\n${rewrite.diff}` })), rewrites: session.rewrites };
}
