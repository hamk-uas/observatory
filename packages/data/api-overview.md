# @observatory/data at a glance

This package exposes the normalized STAC data model, the schema metadata helpers used by the UI, and the validation utilities that turn raw STAC JSON into typed objects. The [`@observatory/data/ndarray`](modules/ndarray.html) subpath adds in-memory N-dimensional array loading (NetCDF4) backed by jax-js wasm buffers.

## Functions

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="functions/index.buildDataFrom.html"><code>buildDataFrom</code></a></dt><dd style="margin:0;">Loads a STAC document and wraps it in the lazy data hierarchy used by the web app.</dd>
	<dt style="margin:0;"><a href="functions/index.buildSTACFrom.html"><code>buildSTACFrom</code></a></dt><dd style="margin:0;">Fetches a STAC Catalog, Collection, or Feature and returns the matching normalized subclass.</dd>
	<dt style="margin:0;"><a href="functions/index.getSTACComponentFieldSchemaInfo.html"><code>getSTACComponentFieldSchemaInfo</code></a></dt><dd style="margin:0;">Looks up title and description metadata for a specific STAC field on a component type.</dd>
	<dt style="margin:0;"><a href="functions/index.getSTACComponentSchemaInfo.html"><code>getSTACComponentSchemaInfo</code></a></dt><dd style="margin:0;">Looks up title and description metadata for a whole STAC component schema.</dd>
	<dt style="margin:0;"><a href="functions/index.getSTACFieldSchemaInfo.html"><code>getSTACFieldSchemaInfo</code></a></dt><dd style="margin:0;">Looks up title and description metadata for a version-wide STAC field.</dd>
	<dt style="margin:0;"><a href="functions/index.isSTACAsset.html"><code>isSTACAsset</code></a></dt><dd style="margin:0;">Narrows unknown values to valid STAC asset objects.</dd>
	<dt style="margin:0;"><a href="functions/index.isSTACLink.html"><code>isSTACLink</code></a></dt><dd style="margin:0;">Narrows unknown values to valid STAC link objects.</dd>
	<dt style="margin:0;"><a href="functions/index.materializeProperties.html"><code>materializeProperties</code></a></dt><dd style="margin:0;">Flattens inherited property objects into a plain serializable record.</dd>
	<dt style="margin:0;"><a href="functions/index.resolveS3Href.html"><code>resolveS3Href</code></a></dt><dd style="margin:0;">Rewrites an <code>s3://bucket/key</code> asset href to a path-style HTTPS URL on a given endpoint.</dd>
	<dt style="margin:0;"><a href="functions/index.resolveSTACHref.html"><code>resolveSTACHref</code></a></dt><dd style="margin:0;">Resolves a possibly relative STAC href against a base document URL.</dd>
	<dt style="margin:0;"><a href="functions/index.validateLoadedSTACDocument.html"><code>validateLoadedSTACDocument</code></a></dt><dd style="margin:0;">Validates loaded STAC JSON and returns non-fatal warnings for recoverable issues.</dd>
</dl>

## Classes

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="classes/index.DataAsset.html"><code>DataAsset</code></a></dt><dd style="margin:0;">A loaded data asset with metadata inherited from its parent feature.</dd>
	<dt style="margin:0;"><a href="classes/index.DataCatalog.html"><code>DataCatalog</code></a></dt><dd style="margin:0;">A loaded top-level STAC catalog with lazy child navigation.</dd>
	<dt style="margin:0;"><a href="classes/index.DataCatalogLike.html"><code>DataCatalogLike</code></a></dt><dd style="margin:0;">Shared base wrapper for loaded catalogs and collections.</dd>
	<dt style="margin:0;"><a href="classes/index.DataChildNode.html"><code>DataChildNode</code></a></dt><dd style="margin:0;">Lazy navigation node for a single STAC child link.</dd>
	<dt style="margin:0;"><a href="classes/index.DataCollection.html"><code>DataCollection</code></a></dt><dd style="margin:0;">A loaded STAC collection with lazy child and item navigation.</dd>
	<dt style="margin:0;"><a href="classes/index.DataComponent.html"><code>DataComponent</code></a></dt><dd style="margin:0;">Base wrapper for loaded data hierarchy nodes.</dd>
	<dt style="margin:0;"><a href="classes/index.DataFeature.html"><code>DataFeature</code></a></dt><dd style="margin:0;">A loaded STAC feature with inherited metadata and filtered data assets.</dd>
	<dt style="margin:0;"><a href="classes/index.DataItemNode.html"><code>DataItemNode</code></a></dt><dd style="margin:0;">Lazy navigation node for a single STAC item link; <code>local()</code>/<code>synthetic()</code> wrap out-of-STAC files and computed products with cached array data.</dd>
	<dt style="margin:0;"><a href="classes/index.STACCatalog.html"><code>STACCatalog</code></a></dt><dd style="margin:0;">A top-level STAC Catalog that groups collections or other catalogs.</dd>
	<dt style="margin:0;"><a href="classes/index.STACCatalogLike.html"><code>STACCatalogLike</code></a></dt><dd style="margin:0;">Abstract base for STAC components that carry a links array.</dd>
	<dt style="margin:0;"><a href="classes/index.STACCollection.html"><code>STACCollection</code></a></dt><dd style="margin:0;">A pure STAC Collection, typically grouping related features under shared metadata.</dd>
	<dt style="margin:0;"><a href="classes/index.STACComponent.html"><code>STACComponent</code></a></dt><dd style="margin:0;">Abstract base class shared by all STAC component types.</dd>
	<dt style="margin:0;"><a href="classes/index.STACFeature.html"><code>STACFeature</code></a></dt><dd style="margin:0;">A pure STAC Feature representing a single spatio-temporal asset.</dd>
</dl>

## Interfaces

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="interfaces/index.STACAsset.html"><code>STACAsset</code></a></dt><dd style="margin:0;">A raw STAC asset object from a Feature's assets dictionary.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACChildComponentRef.html"><code>STACChildComponentRef</code></a></dt><dd style="margin:0;">A STAC link whose rel is exactly child.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACItemComponentRef.html"><code>STACItemComponentRef</code></a></dt><dd style="margin:0;">A STAC link whose rel is exactly item.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACLink.html"><code>STACLink</code></a></dt><dd style="margin:0;">A generic STAC link object as defined by the spec.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACSchemaInfo.html"><code>STACSchemaInfo</code></a></dt><dd style="margin:0;">Title and description metadata extracted from the vendored schemas.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACValidationWarning.html"><code>STACValidationWarning</code></a></dt><dd style="margin:0;">A non-fatal schema mismatch recorded while loading a STAC document.</dd>
</dl>

## Type Aliases

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="types/index.STACComponentType.html"><code>STACComponentType</code></a></dt><dd style="margin:0;">The three top-level entity types defined by the STAC specification.</dd>
</dl>

## N-dimensional arrays (`@observatory/data/ndarray`)

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="functions/ndarray.loadNetCDF.html"><code>loadNetCDF</code></a></dt><dd style="margin:0;">Decodes a NetCDF4 (HDF5) file from bytes or a URL into an <code>NdDataset</code> of labelled arrays.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.loadGeoTIFF.html"><code>loadGeoTIFF</code></a></dt><dd style="margin:0;">Decodes a single-band GeoTIFF into an <code>NdDataset</code> with cell-centre coordinates.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.createDataArray.html"><code>createDataArray</code></a></dt><dd style="margin:0;">Uploads a typed array to the backend as a labelled array; <code>createDataset</code> groups arrays.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.alignGrid.html"><code>alignGrid</code></a></dt><dd style="margin:0;">Re-orients one grid to broadcast against another by comparing coordinates.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.co2MassRaster.html"><code>co2MassRaster</code></a></dt><dd style="margin:0;">Converts an areal CO2 flux to mass per cell (Mt a-1) using a cell-area grid.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.sumMasked.html"><code>sumMasked</code></a></dt><dd style="margin:0;">Multiplies by a mask and sums over its dimensions, treating NaN as 0.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.gridGeometry.html"><code>gridGeometry</code></a></dt><dd style="margin:0;">Derives the cell-edge extent and row order of a 2-D array from its coordinate variables.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.selectDisplayVariable.html"><code>selectDisplayVariable</code></a></dt><dd style="margin:0;">Picks the first variable with exactly two non-trivial dimensions.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.ensureArrayBackend.html"><code>ensureArrayBackend</code></a></dt><dd style="margin:0;">Initialises the jax-js wasm device once.</dd>
	<dt style="margin:0;"><a href="interfaces/ndarray.NdDataset.html"><code>NdDataset</code></a></dt><dd style="margin:0;">In-memory collection of variables sharing dimensions and coordinates.</dd>
	<dt style="margin:0;"><a href="interfaces/ndarray.NdDataArray.html"><code>NdDataArray</code></a></dt><dd style="margin:0;">Labelled array (dims, coords, attrs) whose values live in a backend buffer.</dd>
</dl>