test('S3 resolution accepts already-encoded asset URLs without double encoding', async () => {
  const { resolveS3Href } = await import('../dist/index.js');
  const raw = 's3://bucket/Hyyti\u00e4l\u00e4/flux data.csv';
  const expected = 'https://lake.example.org/bucket/Hyyti%C3%A4l%C3%A4/flux%20data.csv';
  assert.equal(resolveS3Href(raw, 'https://lake.example.org'), expected);
  assert.equal(resolveS3Href(new URL(raw).href, 'https://lake.example.org'), expected);
});

test('spatial mean statistics preserve coordinates and exclude missing cells from their denominator', async () => {
  const { createDataArray, spatialMeanStatistics } = await import('../dist/ndarray.js');
  const coords = [{ name: 'time', dim: 'time', values: Float64Array.of(10, 20, 30), attrs: {} }];
  const values = await createDataArray({ name: 'flux', dims: ['x', 'time'], shape: [2, 3], dtype: 'float32',
    values: Float32Array.of(2, NaN, NaN, 8, 4, NaN), attrs: { units: 'mol m-2' }, coords });
  const area = await createDataArray({ name: 'area', dims: ['x', 'time'], shape: [2, 1],
    values: Float64Array.of(1, 3), attrs: { units: 'm2' } });
  try {
    for (const weighted of [false, true]) {
      const stats = await spatialMeanStatistics(values, [0], weighted ? area : undefined);
      try {
        assert.deepEqual([...await stats.sums.toTypedArray()], weighted ? [26, 12, 0] : [10, 4, 0]);
        assert.deepEqual([...await stats.weights.toTypedArray()], weighted ? [4, 3, 0] : [2, 1, 0]);
        assert.deepEqual(stats.sums.dims, ['time']);
        assert.deepEqual([...stats.sums.coords.get('time').values], [10, 20, 30]);
        assert.deepEqual([...stats.weights.coords.get('time').values], [10, 20, 30]);
        assert.equal(stats.sums.attrs.units, weighted ? 'mol' : 'mol m-2');
        assert.equal(stats.weights.attrs.units, weighted ? 'm2' : '1');
      } finally { stats.sums.dispose(); stats.weights.dispose(); }
    }
    await assert.rejects(spatialMeanStatistics(values, [2]), /Invalid spatial reduction axes/);
    await assert.rejects(spatialMeanStatistics(area, [0], values), /broadcastable/);
  } finally { values.dispose(); area.dispose(); }
});

test('elementwise multiplication calculates units without converting values or inventing missing units', async () => {
  const { createDataArray, multiplyArrays } = await import('../dist/ndarray.js');
  const left = await createDataArray({ name: 'flux', dims: ['x'], shape: [2], values: Float64Array.from([2, 3]), attrs: { units: 'mol / m2 / s' } });
  const right = await createDataArray({ name: 'area', dims: ['x'], shape: [2], values: Float64Array.from([4, 5]), attrs: { units: 'm2' } });
  const unknown = await createDataArray({ name: 'unknown', dims: ['x'], shape: [2], values: Float64Array.from([4, 5]) });
  try {
    const product = await multiplyArrays(left, right);
    try {
      assert.equal(product.attrs.units, 'mol s^-1');
      assert.deepEqual([...await product.toTypedArray()], [8, 15]);
    } finally { product.dispose(); }
    const missing = await multiplyArrays(left, unknown);
    try { assert.equal(missing.attrs.units, undefined); } finally { missing.dispose(); }
    assert.equal(left.attrs.units, 'mol / m2 / s');
  } finally { left.dispose(); right.dispose(); unknown.dispose(); }
});

test('compiled mean statistics fuse input factors without treating them as denominator weights', async () => {
  const { createDataArray, multiplyArrays, spatialMeanStatistics } = await import('../dist/ndarray.js');
  const dims = ['x', 'time'];
  const data = await createDataArray({ name: 'flux', dims, shape: [3, 2], values: Float64Array.of(2, 0, 5, NaN, 7, 11), attrs: { units: 'mol' } });
  const factors = await createDataArray({ name: 'input_area', dims, shape: [3, 1], values: Float64Array.of(10, NaN, 30), attrs: { units: 'm2' } });
  const area = await createDataArray({ name: 'area', dims, shape: [3, 1], values: Float64Array.of(1, 2, 3), attrs: { units: 'm2' } });
  const product = await multiplyArrays(data, factors, true);
  try {
    for (const weights of [undefined, area]) {
      const expected = await spatialMeanStatistics(product, [0], weights);
      const actual = await spatialMeanStatistics(data, [0], weights, factors);
      try {
        assert.deepEqual([...await actual.sums.toTypedArray()], weights ? [650, 990] : [230, 330]);
        assert.deepEqual([...await actual.weights.toTypedArray()], weights ? [4, 4] : [2, 2]);
        assert.deepEqual(await actual.sums.toTypedArray(), await expected.sums.toTypedArray());
        assert.deepEqual(await actual.weights.toTypedArray(), await expected.weights.toTypedArray());
        assert.equal(actual.sums.attrs.units, expected.sums.attrs.units);
      } finally { [expected.sums, expected.weights, actual.sums, actual.weights].forEach(array => array.dispose()); }
    }
    await assert.rejects(spatialMeanStatistics(factors, [0], undefined, data), /broadcastable/);
  } finally { [data, factors, area, product].forEach(array => array.dispose()); }
});

test('JAX multiplication broadcasts singleton labelled axes without repeating input buffers', async () => {
  const { createDataArray, multiplyArrays } = await import('../dist/ndarray.js');
  const coords = [{ name: 'time', dim: 'time', values: Float64Array.from([10, 20, 30]), attrs: {} }];
  const cube = await createDataArray({ name: 'flux', dims: ['x', 'time'], shape: [2, 3], values: Float64Array.from([1, 2, 3, 4, 5, 6]), coords });
  const area = await createDataArray({ name: 'area', dims: ['x', 'time'], shape: [2, 1], values: Float64Array.from([2, 3]),
    coords: [{ ...coords[0], values: Float64Array.of(10) }] });
  try {
    await assert.rejects(multiplyArrays(cube, area), /matching dimensions and shapes/);
    for (const [left, right] of [[cube, area], [area, cube]]) {
      const result = await multiplyArrays(left, right, true);
      try {
        assert.deepEqual(result.shape, [2, 3]);
        assert.deepEqual([...result.coords.get('time').values], [10, 20, 30]);
        assert.deepEqual([...await result.toTypedArray()], [2, 4, 6, 12, 15, 18]);
      } finally { result.dispose(); }
    }
    assert.deepEqual([...await area.toTypedArray()], [2, 3]);
  } finally { cube.dispose(); area.dispose(); }
});

test('fused weighted spatial sums are bit-identical to multiply-then-sum, including broadcasting and missing cells', async () => {
  const { createDataArray, multiplyArrays, sumSpatial, weightedSumSpatial } = await import('../dist/ndarray.js');
  const dims = ['time', 'y', 'x'];
  for (const [time, rows, columns, seed] of [[1, 15, 18, 1], [3, 7, 13, 2], [2, 1, 1, 3], [4, 9, 5, 5]]) {
    let state = seed * 7919;
    const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
    const missingRate = seed === 5 ? 1 : 0.3;
    const data = await createDataArray({ name: 'flux', dims, shape: [time, rows, columns], attrs: { units: 'mol m-2 s-1' },
      values: Float64Array.from({ length: time * rows * columns }, () => random() < missingRate ? NaN : (random() - 0.5) * 10 ** Math.floor(random() * 10 - 5)) });
    const weights = await createDataArray({ name: 'area', dims, shape: [1, rows, columns], attrs: { units: 'm2' },
      values: Float64Array.from({ length: rows * columns }, () => random() < 0.2 ? NaN : random() * 1e7) });
    const product = await multiplyArrays(data, weights, true);
    const expected = await sumSpatial(product, [1, 2]);
    const actual = await weightedSumSpatial(data, weights, [1, 2]);
    try {
      assert.deepEqual(actual.shape, [time]);
      assert.deepEqual(actual.dims, ['time']);
      assert.equal(actual.attrs.units, 'mol s^-1');
      const [left, right] = [await expected.toTypedArray(), await actual.toTypedArray()];
      assert.ok([...left].every((value, index) => Object.is(value, right[index])), `${[...left]} vs ${[...right]}`);
      if (seed === 5) assert.ok([...right].every(Number.isNaN), 'all-missing slices stay missing');
    } finally { [data, weights, product, expected, actual].forEach(array => array.dispose()); }
  }
  const narrow = await createDataArray({ name: 'flux', dims: ['y', 'x'], shape: [1, 2], values: Float32Array.of(1.5, NaN), dtype: 'float32' });
  const wide = await createDataArray({ name: 'area', dims: ['y', 'x'], shape: [1, 2], values: Float64Array.of(2, 3) });
  try {
    const result = await weightedSumSpatial(narrow, wide, [0, 1]);
    try { assert.deepEqual([...await result.toTypedArray()], [3]); } finally { result.dispose(); }
    await assert.rejects(weightedSumSpatial(wide, narrow, [2]), /Invalid spatial reduction axes/);
    const other = await createDataArray({ name: 'area', dims: ['x', 'y'], shape: [2, 1], values: Float64Array.of(2, 3) });
    try { await assert.rejects(weightedSumSpatial(wide, other, [0, 1]), /broadcastable/); } finally { other.dispose(); }
  } finally { narrow.dispose(); wide.dispose(); }
});

test('CSV timestamps default to UTC with one warning, while explicit offsets remain authoritative', async () => {
  const { createCSVDecoder } = await import('../dist/ndarray.js');
  for (const [timestampFormat, labels, expectedWarnings] of [
    ['yyyyMMddHHmm', ['202001010000', '202001010030'], 1],
    ['iso8601', ['2020-01-01T00:00:00', '2020-01-01T00:30:00'], 1],
    ['iso8601', ['2020-01-01T02:00:00+02:00', '2020-01-01T02:30:00+02:00'], 0],
  ]) {
    const warnings = [];
    const decoder = createCSVDecoder({ variables: [{ name: 'flux' }], onWarning: message => warnings.push(message),
      sampling: { startColumn: 'time', timestampFormat, periodMilliseconds: 1800000 } });
    const start = Date.parse('2020-01-01T00:00:00Z');
    const chunk = await decoder.open({ id: 'month', href: 'https://example.org/data.csv', start, end: start + 3600000 },
      { signal: new AbortController().signal, fetch: async () => new Response(`time,flux\n${labels[0]},1\n${labels[1]},2`) });
    const array = await chunk.readVariable('flux');
    assert.deepEqual([...await array.toTypedArray()], [1, 2]);
    assert.equal(warnings.length, expectedWarnings);
    if (expectedWarnings) assert.match(warnings[0], /UTC is assumed/);
    array.dispose(); chunk.dispose();
  }
});

test('ISO date-only CSV timestamps use validated calendar midnights and respect configured offsets', async () => {
  const { parseCSVTimestamp } = await import('../dist/csv.js');
  const sampling = { startColumn: 'date', timestampFormat: 'iso8601', periodMilliseconds: 86400000 };
  let warnings = 0;
  const warn = () => { warnings++; };
  assert.equal(parseCSVTimestamp('2020-02-29', sampling, warn), Date.UTC(2020, 1, 29));
  assert.equal(warnings, 1);
  assert.equal(parseCSVTimestamp('2020-03-01', { ...sampling, timezoneOffsetMinutes: 120 }, warn), Date.UTC(2020, 1, 29, 22));
  assert.equal(warnings, 1);
  for (const date of ['2019-02-29', '2020-02-30', '2020-13-01', '2020-00-01', '2020-01-00']) {
    assert.throws(() => parseCSVTimestamp(date, sampling, warn), /Invalid timestamp/);
  }
});

test('annual CSV sampling preserves calendar years, missing years and leap-year spacing', async () => {
  const { createCSVDecoder } = await import('../dist/ndarray.js');
  const { planCSVFeatureCube } = await import('../dist/csv.js');
  const sampling = { startColumn: 'date', timestampFormat: 'yyyy', calendarStep: 'P1Y', periodMilliseconds: 0 };
  const asset = { key: 'annual', href: 'https://example.org/annual.csv', ownProperties: { type: 'text/csv' } };
  const feature = { dataAssets: [asset], effectiveProperties: { start_datetime: '2019-01-01T00:00:00Z', end_datetime: '2022-12-31T23:59:59Z' } };
  const plan = planCSVFeatureCube(feature, { sampling, assetEnd: 'inclusive', variables: [{ name: 'flux' }] });
  assert.equal(plan.sources[0].end, Date.UTC(2023, 0, 1));
  const decoder = createCSVDecoder({ variables: [{ name: 'flux' }], sampling });
  const open = text => decoder.open(plan.sources[0], { signal: new AbortController().signal, fetch: async () => new Response(text) });
  const chunk = await open('date,flux\n2019,1\n2020,2\n2022,4\n');
  const array = await chunk.readVariable('flux');
  try {
    assert.deepEqual([...await array.toTypedArray()], [1, 2, NaN, 4]);
    const times = [...array.coords.get('time').values];
    assert.deepEqual(times, [2019, 2020, 2021, 2022].map(year => Date.UTC(year, 0, 1)));
    assert.equal(times[2] - times[1], 366 * 86400000);
    assert.equal(array.coords.get('time').attrs.sampling_calendar_step, 'P1Y');
    assert.equal(array.coords.get('time').attrs.sampling_period_ms, undefined);
  } finally { array.dispose(); chunk.dispose(); }
  await assert.rejects(open('date,flux\n2020,1\n2020,2'), /Duplicate timestamp/);
  await assert.rejects(open('date,flux\n2020-02-30,1'), /Invalid year timestamp/);
  await assert.rejects(open('date,flux\n2023,1'), /outside chunk/);
  await assert.rejects(decoder.open({ ...plan.sources[0], start: Date.UTC(2019, 1, 1) }, { signal: new AbortController().signal }), /January 1/);
  assert.doesNotThrow(() => createCSVDecoder({ variables: [], sampling: { ...sampling, timezoneOffsetMinutes: 60 } }));
  assert.throws(() => createCSVDecoder({ variables: [], sampling: { ...sampling, timezoneOffsetMinutes: 841 } }), /timezoneOffsetMinutes/);
});

test('lazy cube cancellation is per caller and disposal releases arrays after shared work', async () => {
  const { LazyDataCube, createDataArray } = await import('../dist/ndarray.js');
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let sharedSignal;
  let opens = 0;
  let releases = 0;
  const cube = new LazyDataCube({ sources: [{ id: 'one', href: 'https://example.org/one.csv', start: 0, end: 1 }], variables: [{ name: 'value' }],
    decoder: { async open(source, { signal }) { opens++; sharedSignal = signal; started.resolve(); await finish.promise;
      return { async readVariable(name) { return createDataArray({ name, dims: ['time'], shape: [1], values: new Float64Array([7]) }); }, dispose() { releases++; } }; } },
  });
  const controller = new AbortController();
  const cancelled = cube.readChunk('one', ['value'], controller.signal);
  const survivor = cube.readChunk('one', ['value']);
  await started.promise;
  await assert.rejects(cube.releaseChunk('one'), /still loading/);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(sharedSignal.aborted, false);
  finish.resolve();
  assert.deepEqual([...await (await survivor).variables.get('value').toTypedArray()], [7]);
  assert.equal(opens, 1);
  await cube.releaseChunk('one');
  assert.equal(releases, 1);
  await cube.readChunk('one', ['value']);
  assert.equal(opens, 2);
  cube.dispose(); cube.dispose();
  await Promise.resolve();
  assert.equal(releases, 2);
  assert.equal(sharedSignal.aborted, true);
});

test('lazy chunk streams yield completion order, share work and retry failed opens', async () => {
  const { LazyDataCube, createDataArray } = await import('../dist/ndarray.js');
  const slowStarted = Promise.withResolvers();
  const releaseSlow = Promise.withResolvers();
  const attempts = new Map();
  let active = 0;
  let peak = 0;
  const cube = new LazyDataCube({ concurrency: 2,
    sources: ['slow', 'fast', 'retry'].map((id, index) => ({ id, href: `https://example.org/${id}`, start: index, end: index + 1 })),
    variables: [{ name: 'value' }], decoder: { async open(source) {
      const attempt = (attempts.get(source.id) ?? 0) + 1;
      attempts.set(source.id, attempt);
      active++; peak = Math.max(peak, active);
      try {
        if (source.id === 'slow') { slowStarted.resolve(); await releaseSlow.promise; }
        if (source.id === 'retry' && attempt === 1) throw new Error('temporary fetch failure');
        return { readVariable: name => createDataArray({ name, dims: ['time'], shape: [1], values: new Float64Array([source.start]) }) };
      } finally { active--; }
    } },
  });
  try {
    const stream = cube.stream({ variables: ['value'] });
    const first = await stream.next();
    await slowStarted.promise;
    assert.equal(first.value.chunk.source.id, 'fast');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(attempts.get('retry'), 1, 'a freed slot is refilled before the consumer pulls');
    const failed = await stream.next();
    assert.equal(failed.value.status, 'error');
    assert.equal(failed.value.source.id, 'retry');
    const recovered = await cube.readChunk('retry', ['value']);
    assert.equal(recovered.source.id, 'retry');
    releaseSlow.resolve();
    assert.equal((await stream.next()).value.chunk.source.id, 'slow');
    assert.equal((await stream.next()).done, true);
    assert.equal(attempts.get('slow'), 1);
    assert.equal(attempts.get('fast'), 1);
    assert.equal(attempts.get('retry'), 2);
    assert.ok(peak <= 2);
  } finally { releaseSlow.resolve(); cube.dispose(); }
});

test('streams open every chunk at once by default and abort downloads nobody still requests', async () => {
  const { LazyDataCube, createDataArray } = await import('../dist/ndarray.js');
  const signals = new Map();
  const release = Promise.withResolvers();
  const cube = new LazyDataCube({ sources: ['a', 'b', 'c'].map((id, index) => ({ id, href: `https://example.org/${id}`, start: index, end: index + 1 })),
    variables: [{ name: 'value' }], decoder: { async open(source, { signal }) {
      signals.set(source.id, signal);
      await Promise.race([release.promise, new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))]);
      return { readVariable: name => createDataArray({ name, dims: ['time'], shape: [1], values: new Float64Array([source.start]) }) };
    } } });
  try {
    const first = new AbortController();
    const stream = cube.stream({ variables: ['value'], signal: first.signal });
    const pending = stream.next();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual([...signals.keys()], ['a', 'b', 'c']);
    const replacement = cube.stream({ variables: ['value'], start: 1 });
    const replacementNext = replacement.next();
    first.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(signals.get('a').aborted, true, 'unrequested download is aborted');
    assert.equal(signals.get('b').aborted, false, 'a replacement request keeps a shared download');
    release.resolve();
    const loaded = [(await replacementNext).value, (await replacement.next()).value].map(event => event.chunk.source.id).sort();
    assert.deepEqual(loaded, ['b', 'c']);
    assert.equal((await cube.readChunk('a', ['value'])).source.id, 'a');
  } finally { release.resolve(); cube.dispose(); }
});

test('disposing a cube during decoding rejects readers and closes late decoded resources', async () => {
  const { LazyDataCube } = await import('../dist/ndarray.js');
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const cube = new LazyDataCube({ sources: [{ id: 'one', href: 'https://example.org/one', start: 0, end: 1 }], variables: [{ name: 'value' }],
    decoder: { async open() { started.resolve(); await finish.promise; return { readVariable() { throw new Error('must not allocate'); }, dispose() { closed.resolve(); } }; } },
  });
  const pending = cube.readChunk('one', ['value']);
  await started.promise;
  cube.dispose();
  await assert.rejects(pending, { name: 'AbortError' });
  finish.resolve();
  await closed.promise;
});

test('CSV chunk failures are explicit and do not poison retries', async () => {
  const { LazyDataCube, createCSVDecoder } = await import('../dist/ndarray.js');
  const start = Date.parse('2020-01-01T00:00:00Z');
  const variables = [{ name: 'value', metadata: { nodata: -9999 } }];
  const invalid = [
    ['time,value\n202001010000,1\n202001010000,2', /Duplicate timestamp/],
    ['time,value\n202001010015,1', /off sampling grid/],
    ['time,value\n202002300000,1', /Invalid calendar/],
    ['time,value,value\n202001010000,1,2', /duplicate CSV headers/],
    ['other,value\n202001010000,1', /Missing timestamp/],
    ['time,value\n202001010000,1,extra', /row width/],
    ['time,value\n202001010000,"unfinished', /Malformed CSV/],
  ];
  for (const [csv, error] of invalid) {
    let calls = 0;
    const cube = new LazyDataCube({ sources: [{ id: 'one', href: 'https://example.org/one.csv', start, end: start + 3600000 }], variables,
      decoder: createCSVDecoder({ variables, sampling: { startColumn: 'time', timestampFormat: 'yyyyMMddHHmm', timezoneOffsetMinutes: 0, periodMilliseconds: 1800000 } }),
      fetch: async () => new Response(++calls === 1 ? csv : 'time,value\n202001010000,-9999\n,123\n202001010030,2'),
    });
    try {
      await assert.rejects(cube.readChunk('one', ['value']), error);
      const result = await cube.readChunk('one', ['value']);
      assert.equal(calls, 2);
      assert.deepEqual([...await result.variables.get('value').toTypedArray()], [NaN, 2]);
      assert.equal(result.variables.get('value').attrs.missing_timestamp_rows, 1);
    } finally { cube.dispose(); }
  }
});

test('feature CSV cubes use inherited metadata, variable-sized months and explicit coverage semantics', async () => {
  const { DataFeature, STACFeature } = await import('../dist/index.js');
  const { createCSVFeatureCube, listFeatureVariables } = await import('../dist/ndarray.js');
  const feature = new DataFeature(new STACFeature({ id: 'station', sourceHref: 'https://example.org/item.json', properties: {}, assets: {
    jan: { href: 'jan.csv', type: 'text/csv', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-31T23:59:59Z' },
    feb: { href: 'feb.csv', roles: ['data'], start_datetime: '2020-02-01T00:00:00Z', end_datetime: '2020-02-29T23:59:59Z' },
  } }), { 'table:columns': [{ name: 'flux', unit: 'mol', 'obs:related': [{ column: 'flag', relation: 'quality_flag' }] }, { name: 'flag' }],
    item_assets: { feb: { type: 'text/csv' } } });
  assert.deepEqual(listFeatureVariables(feature).map(variable => variable.name), ['flux', 'flag']);
  const fetched = [];
  const cube = createCSVFeatureCube(feature, { assetEnd: 'inclusive', concurrency: 1,
    sampling: { startColumn: 'start', timestampFormat: 'iso8601', periodMilliseconds: 1800000 },
    fetch: async href => { fetched.push(href); return new Response('start,flux,flag\n2020-02-01T00:00:00Z,5,0\n'); },
  });
  assert.equal(fetched.length, 0);
  assert.equal((cube.sources[0].end - cube.sources[0].start) / 1800000, 31 * 48);
  assert.equal((cube.sources[1].end - cube.sources[1].start) / 1800000, 29 * 48);
  try {
    const events = [];
    for await (const event of cube.stream({ variables: ['flux'], start: Date.parse('2020-02-01T00:00:00Z') })) events.push(event);
    assert.equal(events.length, 1);
    assert.equal(events[0].status, 'loaded');
    assert.deepEqual(fetched, ['https://example.org/feb.csv']);
    assert.equal(events[0].chunk.variables.get('flux').shape[0], 29 * 48);
    assert.equal(events[0].chunk.measurements.get('flux').related[0].data.name, 'flag');
  } finally { cube.dispose(); }
});

test('CSV chunks regularize gaps and construct requested measurement and quality arrays together', async () => {
  const { LazyDataCube, createCSVDecoder } = await import('../dist/ndarray.js');
  const start = Date.parse('2020-01-01T00:00:00Z');
  const variables = [{ name: 'NEE', related: [{ column: 'NEE_QC', relation: 'quality_flag' }] }, { name: 'NEE_QC' }, { name: 'unused' }];
  let fetches = 0;
  const sampling = { startColumn: 'TIMESTAMP_START', endColumn: 'TIMESTAMP_END', timestampFormat: 'yyyyMMddHHmm', periodMilliseconds: 1800000, timezoneOffsetMinutes: 0 };
  assert.throws(() => createCSVDecoder({ sampling: { ...sampling, timezoneOffsetMinutes: 900 }, variables }), /timezoneOffsetMinutes/);
  const cube = new LazyDataCube({ variables, sources: [{ id: 'jan', href: 'https://example.org/jan.csv', start, end: start + 4 * 1800000 }],
    decoder: createCSVDecoder({ sampling, variables }), fetch: async () => { fetches++; return new Response('TIMESTAMP_START,TIMESTAMP_END,NEE,NEE_QC,unused\n202001010000,202001010030,1,0,"unparsed,text"\n202001010100,202001010130,,2,no\n202001010130,202001010200,4,,no\n'); } });
  try {
    const [first, second] = await Promise.all([cube.readChunk('jan', ['NEE']), cube.readChunk('jan', ['NEE_QC'])]);
    assert.equal(fetches, 1);
    assert.deepEqual([...await first.variables.get('NEE').toTypedArray()], [1, NaN, NaN, 4]);
    assert.deepEqual([...await second.variables.get('NEE_QC').toTypedArray()], [0, NaN, 2, NaN]);
    assert.equal(first.variables.size, 2);
    assert.equal(first.measurements.get('NEE').related[0].data, second.variables.get('NEE_QC'));
    assert.deepEqual([...first.variables.get('NEE').coords.get('time').values], [start, start + 1800000, start + 3600000, start + 5400000]);
    await assert.rejects(cube.readChunk('jan', ['unused']), /Non-numeric/);
    assert.equal(fetches, 1);
  } finally { cube.dispose(); }
});

test('lazy cubes share chunk decoding and companion arrays between concurrent readers', async () => {
  const { LazyDataCube, createDataArray } = await import('../dist/ndarray.js');
  let opens = 0;
  const reads = [];
  const cube = new LazyDataCube({ sources: [{ id: 'month', href: 'https://example.org/month.csv', start: 0, end: 3600000 }],
    variables: [{ name: 'flux', related: [{ column: 'qc', relation: 'quality_flag' }] }, { name: 'qc' }],
    decoder: { async open() { opens++; return { async readVariable(name) { reads.push(name); return createDataArray({ name, dims: ['time'], shape: [2], values: new Float64Array([1, 2]) }); } }; } },
  });
  assert.equal(opens, 0);
  try {
    const [first, second] = await Promise.all([cube.readChunk('month', ['flux']), cube.readChunk('month', ['qc'])]);
    assert.equal(opens, 1);
    assert.deepEqual(reads.sort(), ['flux', 'qc']);
    assert.equal(first.measurements.get('flux').related[0].data, second.variables.get('qc'));
    assert.deepEqual([...await first.variables.get('flux').toTypedArray()], [1, 2]);
    await assert.rejects(cube.readChunk('month', ['missing']), /Unknown variable/);
  } finally { cube.dispose(); }
  await assert.rejects(cube.readChunk('month', ['flux']), /disposed/);
});

import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { ellipsoidAreaPrimitive, geographicCellArea, GRS80, resolveS3Href, WGS84 } from '../dist/index.js';
import { regularAxisStep } from '../dist/utils.js';
import { alignGrid, cellAreaRaster, co2MassRaster, createDataArray, createDataset, gridGeometry, loadGeoTIFF, loadNetCDF, MOLAR_MASS_CO2, selectDisplayVariable, sumMasked } from '../dist/ndarray.js';
import { writeArrayBuffer } from 'geotiff';

const h5 = await import('h5wasm/node');
await h5.ready;

let dir;
let fixtureBytes;

const FILL = 9.96921e36;

/** Builds a NetCDF4-style HDF5 file: flux(time,lat,lon) with dimension scales lat/lon/time. */
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'observatory-ndarray-'));
  const path = join(dir, 'fixture.nc');
  const file = new h5.File(path, 'w');
  const lat = [58.5, 59.5, 60.5];
  const lon = [14.5, 15.5, 16.5, 17.5];
  const flux = new Float32Array(3 * 4);
  for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) flux[row * 4 + col] = row * 10 + col;
  flux[5] = FILL;

  file.create_dataset({ name: 'time', data: [0], dtype: '<d' });
  scale(file.get('time'), 'time', 0);
  file.create_dataset({ name: 'lat', data: lat, dtype: '<d' });
  scale(file.get('lat'), 'lat', 1);
  file.create_dataset({ name: 'lon', data: lon, dtype: '<d' });
  scale(file.get('lon'), 'lon', 2);
  file.create_dataset({ name: 'flux', data: flux, shape: [1, 3, 4], chunks: [1, 2, 3], dtype: '<f' });
  const fluxDataset = file.get('flux');
  fluxDataset.create_attribute('_FillValue', new Float32Array([FILL]), [1], '<f');
  fluxDataset.create_attribute('units', 'mol m-2 year-1');
  fluxDataset.create_attribute('_Netcdf4Coordinates', new Int32Array([0, 1, 2]), [3], '<i');
  file.create_attribute('Conventions', 'CF-1.4');
  file.close();
  fixtureBytes = await readFile(path);
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

function scale(dataset, name, dimid) {
  dataset.create_attribute('CLASS', 'DIMENSION_SCALE');
  dataset.create_attribute('NAME', name);
  dataset.create_attribute('_Netcdf4Dimid', new Int32Array([dimid]), [1], '<i');
}

test('lazy NetCDF reads bounded hyperslabs with CF packing and disposes the file', async () => {
  const { openNetCDF } = await import('../dist/ndarray.js');
  const session = await openNetCDF(fixtureBytes, { h5, scratchDir: dir });
  const variable = session.variables.get('flux');
  assert.deepEqual(variable.dims, ['time', 'lat', 'lon']);
  assert.deepEqual(variable.chunks, [1, 2, 3]);
  assert.equal(variable.nativeChunks, true);
  const chunk = await session.readChunk('flux', [0, 0, 0]);
  assert.deepEqual(chunk.data.shape, [1, 2, 3]);
  assert.deepEqual([...await chunk.data.toTypedArray()], [0, 1, 2, 10, NaN, 12]);
  chunk.data.dispose();
  const edge = await session.readChunk('flux', [0, 1, 1]);
  assert.deepEqual(edge.data.shape, [1, 1, 1]);
  assert.deepEqual([...await edge.data.toTypedArray()], [23]);
  edge.data.dispose();
  await assert.rejects(session.readChunk('flux', [1, 0, 0]), /Invalid/);
  const values = await session.readChunkValues('flux', [0, 1, 1]);
  assert.deepEqual({ origin: values.origin, shape: values.shape }, { origin: [0, 2, 3], shape: [1, 1, 1] });
  assert.ok(values.values instanceof Float32Array, 'unpacked float32 data stays float32');
  assert.deepEqual([...values.values], [23]);
  assert.deepEqual([...(await session.readChunkValues('flux', [0, 0, 0])).values], [0, 1, 2, 10, NaN, 12]);
  await assert.rejects(session.readChunkValues('flux', [1, 0, 0]), /Invalid/);
  session.dispose(); session.dispose();
  await assert.rejects(session.readChunk('flux', [0, 0, 0]), /disposed/);
  await assert.rejects(session.readChunkValues('flux', [0, 0, 0]), /disposed/);
});

test('CF value decoding keeps unpacked float32 and small integers compact, decoding packed data in float64', async () => {
  const { decodeCFValues, cfValueType } = await import('../dist/ndarray.js');
  const fill = -3.4028234663852886e38;
  const raw = Float32Array.of(1.1, fill, 2.5);
  const decoded = decodeCFValues(raw, { _FillValue: fill }, true);
  assert.equal(decoded, raw, 'an owned float32 array is decoded in place');
  assert.deepEqual([...decoded], [Math.fround(1.1), NaN, 2.5]);
  const copied = decodeCFValues(Float32Array.of(1.1, fill), { _FillValue: fill });
  assert.ok(copied instanceof Float32Array);
  const view = new Float32Array(new Float32Array([0, 1, 2, 3]).buffer, 4, 2);
  assert.notEqual(decodeCFValues(view, {}, true), view, 'views into larger buffers are copied');
  assert.deepEqual([...view], [1, 2]);
  // Packed values are scaled in float64 exactly as before, never rounded to float32.
  const packed = decodeCFValues(Float32Array.of(3, 7), { scale_factor: 0.1, add_offset: 0.05 }, true);
  assert.ok(packed instanceof Float64Array);
  assert.deepEqual([...packed], [3 * 0.1 + 0.05, 7 * 0.1 + 0.05]);
  assert.equal(cfValueType(Int16Array.of(-32768, 32767), {}), 'float32');
  assert.equal(cfValueType(Uint8Array.of(255), { _FillValue: 255 }), 'float32');
  assert.equal(cfValueType(Int32Array.of(1 << 30), {}), 'float64', 'large integers are not exact in float32');
  assert.equal(cfValueType(Float64Array.of(1), {}), 'float64');
  assert.equal(cfValueType([1, 2], {}), 'float64');
  assert.deepEqual([...decodeCFValues(Int16Array.of(-32768, 5), { _FillValue: -32768 })], [NaN, 5]);
  // Pages without cross-origin isolation have no SharedArrayBuffer global.
  const shared = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer');
  delete globalThis.SharedArrayBuffer;
  try {
    const owned = Float32Array.of(4, fill);
    assert.equal(decodeCFValues(owned, { _FillValue: fill }, true), owned);
    assert.deepEqual([...owned], [4, NaN]);
  } finally { Object.defineProperty(globalThis, 'SharedArrayBuffer', shared); }
});

function classicFixture(version = 1) {
  const pieces = [];
  const word = value => { const buffer = Buffer.alloc(4); buffer.writeUInt32BE(value); pieces.push(buffer); };
  const name = value => { word(value.length); pieces.push(Buffer.from(value), Buffer.alloc((4 - value.length % 4) % 4)); };
  pieces.push(Buffer.from([67, 68, 70, version])); word(0);
  word(10); word(2); name('lat'); word(2); name('lon'); word(3);
  word(0); word(0); word(11); word(3);
  const offsets = [];
  for (const [label, dims, count] of [['lat', [0], 2], ['lon', [1], 3], ['flux', [0, 1], 6]]) {
    name(label); word(dims.length); dims.forEach(word);
    word(0); word(0); word(5); word(count * 4);
    if (version === 2) word(0);
    offsets.push(pieces.length); word(0);
  }
  let offset = pieces.reduce((size, piece) => size + piece.length, 0);
  [[60, 61], [24, 25, 26], [1, 2, 3, 4, 5, 6]].forEach((values, index) => {
    pieces[offsets[index]].writeUInt32BE(offset);
    const buffer = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => buffer.writeFloatBE(value, index * 4));
    pieces.push(buffer); offset += buffer.length;
  });
  return Buffer.concat(pieces);
}

test('gzip NetCDF supports classic, 64-bit-offset and HDF5 files without HTTP range access', async () => {
  const { openNetCDF } = await import('../dist/ndarray.js');
  for (const bytes of [classicFixture(), classicFixture(2), fixtureBytes]) {
    const compressed = gzipSync(bytes);
    const calls = [];
    const file = await openNetCDF('https://example.org/data.nc.gz?download=1', {
      rangeRequests: true, h5, scratchDir: dir,
      fetch: async (url, init) => { calls.push({ url, init }); return new Response(compressed); },
    });
    try {
      assert.equal(calls.length, 1);
      assert.equal(calls[0].init.headers, undefined);
      const variable = file.variables.get('flux');
      const part = await file.readChunk('flux', variable.dims.map(() => 0));
      assert.equal((await part.data.toTypedArray())[0], bytes === fixtureBytes ? 0 : 1);
      part.data.dispose();
      const values = await file.readChunkValues('flux', variable.dims.map(() => 0));
      assert.equal(values.values[0], bytes === fixtureBytes ? 0 : 1);
      assert.deepEqual(values.shape, variable.chunks.map((size, axis) => Math.min(size, variable.shape[axis])));
      assert.deepEqual([...file.coords.get('lat').values], bytes === fixtureBytes ? [58.5, 59.5, 60.5] : [60, 61]);
    } finally { file.dispose(); }
    const eager = await loadNetCDF(compressed, { h5, scratchDir: dir });
    assert.equal(eager.variables.has('flux'), true);
    eager.dispose();
  }
  await assert.rejects(openNetCDF(new Uint8Array([31, 139, 0])), /./);
  await assert.rejects(openNetCDF('https://example.org/missing.nc.gz', { fetch: async () => new Response('', { status: 404 }) }), /404/);
  await assert.rejects(openNetCDF('https://example.org/cors.nc.gz', { fetch: async () => { throw new TypeError('Failed to fetch'); } }), /CORS Access-Control-Allow-Origin/);
});

test('eager and lazy NetCDF distinguish shared cells from variable integration, including sliced chunks', async () => {
  const { openNetCDF } = await import('../dist/ndarray.js');
  for (const transposed of [false, true]) {
    const path = join(dir, `time-bounds-${transposed}.nc`);
    const file = new h5.File(path, 'w');
    file.create_dataset({ name: 'time', data: [15.5, 45.5, 75.5], dtype: '<d' });
    scale(file.get('time'), 'time', 0);
    file.get('time').create_attribute('units', 'days since 2020-01-01');
    file.get('time').create_attribute('bounds', 'time_bounds');
    file.create_dataset({ name: 'nv', data: [0, 1], dtype: '<i' });
    scale(file.get('nv'), 'nv', 1);
    file.create_dataset({ name: 'time_bounds', data: transposed ? [0, 31, 60, 31, 60, 91] : [0, 31, 31, 60, 60, 91], shape: transposed ? [2, 3] : [3, 2], dtype: '<d' });
    file.get('time_bounds').create_attribute('_Netcdf4Coordinates', new Int32Array(transposed ? [1, 0] : [0, 1]), [2], '<i');
    file.create_dataset({ name: 'flux', data: [1, 2, 3], chunks: [1], dtype: '<d' });
    file.get('flux').create_attribute('_Netcdf4Coordinates', new Int32Array([0]), [1], '<i');
    file.get('flux').create_attribute('cell_methods', 'time: mean');
    file.create_dataset({ name: 'point', data: [4, 5, 6], chunks: [1], dtype: '<d' });
    file.get('point').create_attribute('_Netcdf4Coordinates', new Int32Array([0]), [1], '<i');
    file.get('point').create_attribute('cell_methods', 'time: point');
    file.close();
    const bytes = await readFile(path);
    const dataset = await loadNetCDF(bytes, { h5, scratchDir: dir, variables: ['flux', 'point'] });
    const lazy = await openNetCDF(bytes, { h5, scratchDir: dir, variables: ['flux', 'point'] });
    let chunk;
    try {
      const expected = [Date.UTC(2020, 1, 1), Date.UTC(2020, 2, 1), Date.UTC(2020, 3, 1)];
      assert.deepEqual([...dataset.coords.get('time').cellBounds.end], expected);
      assert.deepEqual([...lazy.coords.get('time').cellBounds.end], expected);
      assert.equal(dataset.variables.get('point').coords.get('time').integration, 'instantaneous');
      assert.equal(dataset.variables.get('point').coords.get('time').bounds, undefined);
      assert.deepEqual([...dataset.variables.get('flux').coords.get('time').bounds.end], expected);
      chunk = await lazy.readChunk('flux', [1]);
      assert.deepEqual([...chunk.data.coords.get('time').bounds.start], [expected[0]]);
      assert.deepEqual([...chunk.data.coords.get('time').bounds.end], [expected[1]]);
    } finally { chunk?.data.dispose(); dataset.dispose(); lazy.dispose(); }
  }
});

test('NetCDF keeps empty attributes, which netCDF-4 stores with a null dataspace', async () => {
  const { openNetCDF } = await import('../dist/ndarray.js');
  // As h5wasm reads obsarray's empty `err_corr_<i>_params`; an empty text attribute (HDF5 string class 3) becomes "".
  const attrs = { err_corr_1_params: { value: null, shape: null, dtype: '<f8', metadata: { type: 1 } },
    comment: { value: null, shape: null, dtype: 'S', metadata: { type: 3 } }, title: { value: 'Flux', shape: [], dtype: 'S' } };
  const module = { ready: Promise.resolve({ FS: { writeFile() {}, unlink() {} } }), Dataset: class {},
    File: class { keys() { return []; } attrs = attrs; close() {} } };
  const session = await openNetCDF(new Uint8Array([0x89, 0x48, 0x44, 0x46]), { h5: module });
  assert.deepEqual(session.attrs, { err_corr_1_params: [], comment: '', title: 'Flux' });
  session.dispose();
});

test('NetCDF range reads cancel the initial body, cache blocks and reject full responses', async () => {
  const { openNetCDF } = await import('../dist/ndarray.js');
  const original = globalThis.XMLHttpRequest;
  const calls = [];
  const node = { stream_ops: { write() {} } };
  let cancelled = 0;
  let removed = 0;
  let status = 206;
  globalThis.XMLHttpRequest = class {
    open(method, url, async) { assert.equal(method, 'GET'); assert.equal(async, false); }
    setRequestHeader(name, value) { assert.equal(name, 'Range'); this.range = value; }
    send() { calls.push(this.range); const [start, end] = this.range.slice(6).split('-').map(Number); this.status = status; this.response = new Uint8Array(end - start + 1).fill(start === 0 ? 7 : 8).buffer; }
    getResponseHeader() { return null; }
  };
  const module = { ready: Promise.resolve({ FS: { createLazyFile() { return node; }, unlink() { removed++; } } }), Dataset: class {},
    File: class { constructor() {
      assert.equal(node.contents.get(0), 7); assert.equal(node.contents.get(300000), 8); assert.equal(node.contents.get(1), 7);
      // Block-copy reads span cached blocks, clamp at the end of the file and keep other stream operations.
      const heap = new Int8Array(new ArrayBuffer(24), 4, 16);
      assert.equal(node.stream_ops.read(null, heap, 2, 8, 262140), 8);
      assert.deepEqual([...heap.subarray(0, 12)], [0, 0, 7, 7, 7, 7, 8, 8, 8, 8, 0, 0]);
      assert.equal(node.stream_ops.read(null, heap, 0, 16, 599996), 4);
      assert.equal(node.stream_ops.read(null, heap, 0, 16, 600000), 0);
      assert.equal(typeof node.stream_ops.write, 'function');
    } keys() { return []; } attrs = {}; close() {} } };
  const fetchImpl = async () => new Response(new ReadableStream({ cancel() { cancelled++; } }), { headers: { 'Content-Length': '600000' } });
  try {
    const session = await openNetCDF('https://example.org/range.nc', { h5: module, rangeRequests: true, fetch: fetchImpl });
    assert.deepEqual(calls, ['bytes=0-262143', 'bytes=262144-524287', 'bytes=524288-599999']);
    assert.equal(cancelled, 1);
    session.dispose();
    status = 200;
    await assert.rejects(openNetCDF('https://example.org/full.nc', { h5: module, rangeRequests: true, fetch: fetchImpl }), /HTTP 206/);
    assert.equal(removed, 2);
  } finally { if (original === undefined) delete globalThis.XMLHttpRequest; else globalThis.XMLHttpRequest = original; }
});

test('NetCDF range access retries once bypassing the HTTP cache, then names the failing asset', async () => {
  const { openNetCDF } = await import('../dist/ndarray.js');
  const original = globalThis.XMLHttpRequest;
  const node = {};
  const headers = [];
  let failUntilRevalidated = true;
  globalThis.XMLHttpRequest = class {
    open() {}
    setRequestHeader(name, value) { this.headers = { ...this.headers, [name]: value }; }
    send() {
      headers.push(this.headers);
      if (failUntilRevalidated && !this.headers['Cache-Control']) throw new DOMException('Failed to load', 'NetworkError');
      const [start, end] = this.headers.Range.slice(6).split('-').map(Number);
      this.status = 206; this.response = new Uint8Array(end - start + 1).fill(7).buffer;
    }
    getResponseHeader() { return null; }
  };
  const module = { ready: Promise.resolve({ FS: { createLazyFile() { return node; }, unlink() {} } }), Dataset: class {},
    File: class { constructor() { assert.equal(node.contents.get(0), 7); } keys() { return []; } attrs = {}; close() {} } };
  const init = [];
  let fail = 0;
  const fetchImpl = async (_url, options) => {
    init.push(options?.cache);
    if (fail-- > 0) throw new TypeError('Failed to fetch');
    return new Response(new ReadableStream({ cancel() {} }), { headers: { 'Content-Length': '1000' } });
  };
  try {
    // A healthy request is never revalidated.
    failUntilRevalidated = false;
    (await openNetCDF('https://example.org/ok.nc', { h5: module, rangeRequests: true, fetch: fetchImpl })).dispose();
    assert.deepEqual(init, [undefined]);
    assert.deepEqual(headers.map(value => value['Cache-Control']), [undefined]);
    // Failures are retried once with cache bypass, so a cached response without CORS headers is replaced.
    failUntilRevalidated = true; fail = 1; init.length = 0; headers.length = 0;
    (await openNetCDF('https://example.org/stale.nc', { h5: module, rangeRequests: true, fetch: fetchImpl })).dispose();
    assert.deepEqual(init, [undefined, 'reload']);
    assert.deepEqual(headers.map(value => value['Cache-Control']), [undefined, 'no-cache']);
    // Persistent failures report the asset and the likely cache cause, not just a browser-internal message.
    fail = 2;
    await assert.rejects(openNetCDF('https://example.org/down.nc', { h5: module, rangeRequests: true, fetch: fetchImpl }), /down\.nc.*bypassing the browser cache.*CORS/s);
    fail = 0;
    globalThis.XMLHttpRequest = class { open() {} setRequestHeader() {} send() { throw new DOMException('Failed to load', 'NetworkError'); } };
    await assert.rejects(openNetCDF('https://example.org/blocked.nc', { h5: module, rangeRequests: true, fetch: fetchImpl }), /range request failed for https:\/\/example\.org\/blocked\.nc.*bypassing the browser cache/s);
  } finally { if (original === undefined) delete globalThis.XMLHttpRequest; else globalThis.XMLHttpRequest = original; }
});

test('loadNetCDF decodes variables, dims, coords and fill values', async () => {
  const dataset = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  try {
    assert.equal(dataset.attrs.Conventions, 'CF-1.4');
    assert.deepEqual([...dataset.coords.keys()].sort(), ['lat', 'lon', 'time']);
    assert.deepEqual([...dataset.variables.keys()], ['flux']);

    const flux = dataset.variables.get('flux');
    assert.deepEqual(flux.dims, ['time', 'lat', 'lon']);
    assert.deepEqual(flux.shape, [1, 3, 4]);
    assert.equal(flux.dtype, 'float32');
    assert.equal(flux.attrs.units, 'mol m-2 year-1');
    assert.equal('CLASS' in flux.attrs, false);
    assert.deepEqual(Array.from(flux.coords.get('lon').values), [14.5, 15.5, 16.5, 17.5]);

    const values = await flux.toTypedArray();
    assert.equal(values.length, 12);
    assert.equal(values[0], 0);
    assert.equal(values[4], 10);
    assert.ok(Number.isNaN(values[5]));
    assert.equal(values[11], 23);
    assert.deepEqual([...flux.values.shape], [1, 3, 4]);
  } finally {
    dataset.dispose();
    dataset.dispose();
  }
});

test('loadNetCDF honours the variables filter and URL sources', async () => {
  const fetchImpl = async () => new Response(fixtureBytes);
  const dataset = await loadNetCDF('https://example.com/fixture.nc', { h5, scratchDir: dir, fetch: fetchImpl, variables: ['missing'] });
  try {
    assert.equal(dataset.variables.size, 0);
    assert.equal(dataset.coords.size, 3);
  } finally {
    dataset.dispose();
  }
});

test('gridGeometry reports cell-edge extent and row order', async () => {
  const dataset = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  try {
    const flux = selectDisplayVariable(dataset);
    assert.equal(flux?.name, 'flux');
    const geometry = gridGeometry(flux);
    assert.deepEqual(geometry.extent, [14, 58, 18, 61]);
    assert.equal(geometry.width, 4);
    assert.equal(geometry.height, 3);
    assert.equal(geometry.xAxis, 2);
    assert.equal(geometry.yAxis, 1);
    assert.equal(geometry.flipY, true);
  } finally {
    dataset.dispose();
  }
});

test('resolveS3Href rewrites s3 hrefs against a path-style endpoint or AWS S3', () => {
  assert.equal(resolveS3Href('s3://bucket/dir/a b/file.nc', 'https://lake.example.org'), 'https://lake.example.org/bucket/dir/a%20b/file.nc');
  assert.equal(resolveS3Href('s3://bucket/dir/a b/file.nc', { endpoint: 'https://lake.example.org/' }), 'https://lake.example.org/bucket/dir/a%20b/file.nc');
  assert.equal(resolveS3Href('https://example.com/x.nc', 'https://lake.example.org'), 'https://example.com/x.nc');
  assert.equal(resolveS3Href('s3://bucket/x.nc'), 'https://bucket.s3.amazonaws.com/x.nc');
  assert.equal(resolveS3Href('s3://bucket/x.nc', { region: 'eu-north-1' }), 'https://bucket.s3.eu-north-1.amazonaws.com/x.nc');
  assert.equal(resolveS3Href('s3://us-west-2.opendata.source.coop/tessera/v1/zarr.json'), 'https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/tessera/v1/zarr.json');
  assert.equal(resolveS3Href('s3://my.bucket/x.nc'), 'https://s3.amazonaws.com/my.bucket/x.nc');
});

/** North-up 3x4 GeoTIFF over the fixture's extent: row 0 is the northern row (lat 60.5). */
function geoTiffBytes(values, nodata) {
  const metadata = {
    width: 4, height: 3,
    ModelPixelScale: [1, 1, 0],
    ModelTiepoint: [0, 0, 0, 14, 61, 0],
    GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, GeographicTypeGeoKey: 4326,
    ...(nodata === undefined ? {} : { GDAL_NODATA: String(nodata) }),
  };
  return new Uint8Array(writeArrayBuffer(Float32Array.from(values), metadata));
}

test('loadGeoTIFF decodes a single band with cell-centre lat/lon coordinates', async () => {
  const bytes = geoTiffBytes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, -9999], -9999);
  const dataset = await loadGeoTIFF(bytes, { name: 'area', attrs: { units: 'm2' } });
  try {
    const area = dataset.variables.get('area');
    assert.deepEqual(area.dims, ['lat', 'lon']);
    assert.deepEqual(area.shape, [3, 4]);
    assert.equal(area.dtype, 'float32');
    assert.equal(area.attrs.units, 'm2');
    assert.equal(area.attrs.crs, 'EPSG:4326');
    assert.deepEqual(Array.from(area.coords.get('lat').values), [60.5, 59.5, 58.5]);
    assert.deepEqual(Array.from(area.coords.get('lon').values), [14.5, 15.5, 16.5, 17.5]);
    const values = await area.toTypedArray();
    assert.equal(values[0], 1);
    assert.ok(Number.isNaN(values[11]));
    assert.deepEqual(gridGeometry(area).extent, [14, 58, 18, 61]);
    assert.equal(gridGeometry(area).flipY, false);
  } finally {
    dataset.dispose();
  }
});

test('cellAreaRaster integrates WGS84 cells from either latitude orientation', async () => {
  const coords = (lat) => [
    { name: 'lat', dim: 'lat', values: Float64Array.from(lat), attrs: {} },
    { name: 'lon', dim: 'lon', values: Float64Array.from([14.5, 15.5, 16.5]), attrs: {} },
  ];
  const lat = [60.5, 59.5, 58.5];
  for (const latitudes of [lat, [...lat].reverse()]) {
    const template = await createDataArray({ name: 'flux', dims: ['lat', 'lon'], shape: [3, 3], values: new Float32Array(9), coords: coords(latitudes) });
    const area = await cellAreaRaster(template);
    try {
      assert.deepEqual(area.dims, ['lat', 'lon']);
      assert.equal(area.attrs.units, 'm2');
      assert.deepEqual(Array.from(area.coords.get('lat').values), latitudes);
      const values = await area.toTypedArray();
      latitudes.forEach((centre, row) => {
        const expected = geographicCellArea(14, centre - 0.5, 15, centre + 0.5);
        for (let column = 0; column < 3; column++) assert.ok(Math.abs(values[row * 3 + column] / expected - 1) < 1e-14);
      });
    } finally {
      area.dispose();
      template.dispose();
    }
  }
  assert.ok(Math.abs(geographicCellArea(-180, -90, 180, 90) / 510065621724088.5 - 1) < 1e-14);
  assert.ok(Math.abs(geographicCellArea(179.5, 0, -179.5, 1) / geographicCellArea(0, 0, 1, 1) - 1) < 1e-14);
  const polar = await createDataArray({ name: 'flux', dims: ['lat', 'lon'], shape: [3, 2], values: new Float32Array(6), coords: [
    { name: 'lat', dim: 'lat', values: Float64Array.from([90, 0, -90]), attrs: {} },
    { name: 'lon', dim: 'lon', values: Float64Array.from([0, 90]), attrs: {} },
  ] });
  const polarArea = await cellAreaRaster(polar);
  polarArea.dispose();
  polar.dispose();
  const irregular = await createDataArray({ name: 'x', dims: ['lat', 'lon'], shape: [3, 2], values: new Float32Array(6), coords: [
    { name: 'lat', dim: 'lat', values: Float64Array.from([1, 2, 4]), attrs: {} }, { name: 'lon', dim: 'lon', values: Float64Array.from([1, 2]), attrs: {} }] });
  assert.throws(() => gridGeometry(irregular), /irregular/);
  await assert.rejects(cellAreaRaster(irregular), /irregular/);
  irregular.dispose();
  // One regularity rule everywhere: a thousandth of a step, or float32 rounding of large projected coordinates.
  assert.equal(regularAxisStep(Float64Array.from([0, 1.0009, 2]), 'x'), 1);
  assert.throws(() => regularAxisStep(Float64Array.from([0, 1.002, 2]), 'x'), /x: irregular/);
  const utm = Float64Array.from({ length: 4 }, (_, index) => Math.fround(7_000_005.3 + index * 10.3));
  assert.equal(regularAxisStep(utm, 'y'), (utm[3] - utm[0]) / 3);
  assert.throws(() => regularAxisStep(Float64Array.from([1]), 'x'), /at least two/);
});

test('geodesy and cellAreaRaster support GRS 80, arbitrary ellipsoids and spheres', async () => {
  // GRS 80 vs WGS 84 differ slightly in flattening (298.257222101 vs 298.257223563); GRS 80 has a slightly smaller semi-minor axis and surface area.
  const wgs84Total = geographicCellArea(-180, -90, 180, 90, WGS84);
  const grs80Total = geographicCellArea(-180, -90, 180, 90, GRS80);
  assert.ok(grs80Total < wgs84Total);
  assert.ok(Math.abs(grs80Total / 510065621718491.25 - 1) < 1e-14);

  // Spherical Earth (e = 0): exact 4 * pi * R^2 total area and exact band area, whether f=0 via omitted/0/Infinity/semiMinorAxis.
  const R = 6371007.181;
  const expectedSphere = 4 * Math.PI * R * R;
  for (const sphere of [
    { semiMajorAxis: R },
    { semiMajorAxis: R, inverseFlattening: 0 },
    { semiMajorAxis: R, inverseFlattening: Infinity },
    { semiMajorAxis: R, semiMinorAxis: R },
  ]) {
    assert.ok(Math.abs(geographicCellArea(-180, -90, 180, 90, sphere) / expectedSphere - 1) < 1e-14);
    assert.ok(Math.abs(ellipsoidAreaPrimitive(30, sphere) / (R * R * 0.5) - 1) < 1e-14);
  }

  // Near-spherical ellipsoid (e < 1e-7) matches Taylor expansion without cancellation or NaN.
  const nearSphere = { semiMajorAxis: R, inverseFlattening: 1e16 };
  assert.ok(Math.abs(geographicCellArea(-180, -90, 180, 90, nearSphere) / expectedSphere - 1) < 1e-14);

  // Arbitrary oblate ellipsoid specified via semiMinorAxis matches inverseFlattening.
  const intlByRf = { name: 'International 1924', semiMajorAxis: 6378388, inverseFlattening: 297 };
  const intlByB = { semiMajorAxis: 6378388, semiMinorAxis: 6378388 * (1 - 1 / 297) };
  assert.ok(Math.abs(geographicCellArea(20, 60, 21, 61, intlByRf) / geographicCellArea(20, 60, 21, 61, intlByB) - 1) < 1e-12);

  // cellAreaRaster threads the ellipsoid argument through.
  const template = await createDataArray({ name: 'flux', dims: ['lat', 'lon'], shape: [2, 2], values: new Float32Array(4), coords: [
    { name: 'lat', dim: 'lat', values: Float64Array.from([60.5, 59.5]), attrs: {} },
    { name: 'lon', dim: 'lon', values: Float64Array.from([24.5, 25.5]), attrs: {} },
  ] });
  const sphereArea = await cellAreaRaster(template, { semiMajorAxis: R });
  try {
    const values = await sphereArea.toTypedArray();
    const expected = geographicCellArea(24, 60, 25, 61, { semiMajorAxis: R });
    assert.ok(Math.abs(values[0] / expected - 1) < 1e-14);
  } finally {
    sphereArea.dispose();
    template.dispose();
  }

  // Invalid ellipsoid definitions fail explicitly.
  assert.throws(() => geographicCellArea(0, 0, 1, 1, { semiMajorAxis: 0 }), /semiMajorAxis/);
  assert.throws(() => geographicCellArea(0, 0, 1, 1, { semiMajorAxis: 6378137, inverseFlattening: 0.5 }), /inverseFlattening/);
  assert.throws(() => geographicCellArea(0, 0, 1, 1, { semiMajorAxis: 6378137, semiMinorAxis: 7000000 }), /semiMinorAxis/);
  assert.throws(() => geographicCellArea(0, 0, 1, 1, { semiMajorAxis: 6378137, inverseFlattening: 298.257223563, semiMinorAxis: 6300000 }), /inconsistent/);
});

test('co2MassRaster and sumMasked derive ellipsoidal cell areas and align them with the ascending-latitude flux', async () => {
  const flux = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  // Mask selects lon 14.5 and 15.5 in every row.
  const mask = await loadGeoTIFF(geoTiffBytes([1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]), { name: 'mask' });
  let mass;
  let total;
  try {
    mass = await co2MassRaster(flux.variables.get('flux'));
    assert.deepEqual(mass.dims, ['time', 'lat', 'lon']);
    assert.equal(mass.attrs.units, 'Mt a-1');
    assert.equal('_FillValue' in mass.attrs, false);
    const massValues = await mass.toTypedArray();
    const perMol = MOLAR_MASS_CO2 / 1e12;
    const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * 1e-6, `${actual} != ${expected}`);
    // Flux rows run from lat 58.5 (row 0) to 60.5 (row 2); the grid is 1 degree wide.
    const area = [58.5, 59.5, 60.5].map(lat => geographicCellArea(14, lat - 0.5, 15, lat + 0.5));
    close(massValues[1], 1 * area[0] * perMol);
    close(massValues[8], 20 * area[2] * perMol);
    assert.ok(Number.isNaN(massValues[5]));

    total = await sumMasked(mass, mask.variables.get('mask'));
    assert.deepEqual(total.dims, ['time']);
    assert.deepEqual(total.shape, [1]);
    assert.equal(total.dtype, 'float64');
    assert.deepEqual(Array.from(total.coords.get('time').values), [0]);
    // Cells (row, col) with col < 2: (0,0)=0,(0,1)=1 in row 0; (1,0)=10,(1,1)=fill in row 1; (2,0)=20,(2,1)=21 in row 2.
    const expected = ((0 + 1) * area[0] + 10 * area[1] + (20 + 21) * area[2]) * perMol;
    const [sum] = await total.toTypedArray();
    close(sum, expected);
  } finally {
    total?.dispose();
    mass?.dispose();
    mask.dispose();
    flux.dispose();
  }
});

test('alignGrid rejects mismatched grids', async () => {
  const flux = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  const shifted = await loadGeoTIFF(new Uint8Array(writeArrayBuffer(new Float32Array(12), {
    width: 4, height: 3, ModelPixelScale: [1, 1, 0], ModelTiepoint: [0, 0, 0, 15, 61, 0], GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, GeographicTypeGeoKey: 4326,
  })));
  try {
    assert.throws(() => alignGrid(shifted.variables.get('band_1'), flux.variables.get('flux')), /Coordinates of lon differ/);
  } finally {
    shifted.dispose();
    flux.dispose();
  }
});

test('createDataArray and createDataset build synthetic datasets', async () => {
  const time = { name: 'time', dim: 'time', values: Float64Array.from([2015, 2016]), attrs: { units: 'year' } };
  const series = await createDataArray({ name: 'total', values: Float64Array.from([1.5, -2.5]), shape: [2], dims: ['time'], attrs: { units: 'Mt a-1' }, coords: [time] });
  const dataset = createDataset({ attrs: { title: 'series' }, variables: [series] });
  try {
    assert.equal(series.dtype, 'float64');
    assert.deepEqual(Array.from(await series.toTypedArray()), [1.5, -2.5]);
    assert.equal(dataset.coords.get('time'), time);
    assert.equal(dataset.variables.get('total'), series);
    await assert.rejects(createDataArray({ name: 'bad', values: new Float32Array(3), shape: [2], dims: ['x'] }), /does not match/);
  } finally {
    dataset.dispose();
  }
});

test('extracts root WKT EPSG codes, synthesizes CF grid_mapping CRSs, and carries storage/runtime dtypes and CRS in NetCDF and ops', async () => {
  const { extractWktEpsgCode, parseCFGridMapping, openNetCDF, multiplyArrays } = await import('../dist/ndarray.js');

  // Nested ellipsoid/datum/base-CRS EPSG codes must never shadow the outer projected CRS authority code.
  const wkt3067 = 'PROJCS["ETRS89 / TM35FIN(E,N)",GEOGCS["ETRS89",DATUM["European_Terrestrial_Reference_System_1989",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],AUTHORITY["EPSG","6258"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],AUTHORITY["EPSG","4258"]],PROJECTION["Transverse_Mercator"],AUTHORITY["EPSG","3067"]]';
  assert.equal(extractWktEpsgCode(wkt3067), 'EPSG:3067');
  assert.equal(extractWktEpsgCode('PROJCRS["ETRS89-extended / LAEA Europe",BASEGEOGCRS["ETRS89",ID["EPSG",4258]],ID["EPSG",3035]]'), 'EPSG:3035');

  // CF parameter synthesis recognizes canonical ETRS89 CRSs and custom non-EPSG projections, and rejects unsupported grid mappings.
  assert.equal(parseCFGridMapping({
    grid_mapping_name: 'lambert_azimuthal_equal_area',
    latitude_of_projection_origin: 52, longitude_of_projection_origin: 10,
    false_easting: 4321000, false_northing: 3210000,
    semi_major_axis: 6378137, inverse_flattening: 298.257222101,
  })?.crs, 'EPSG:3035');
  assert.equal(parseCFGridMapping({
    grid_mapping_name: 'latitude_longitude',
    semi_major_axis: 6378137, inverse_flattening: 298.257222101,
  })?.crs, 'EPSG:4258');
  const sphericalSin = parseCFGridMapping({
    grid_mapping_name: 'sinusoidal', longitude_of_projection_origin: 0, earth_radius: 6371007.181,
  });
  assert.match(sphericalSin?.crs ?? '', /^CF:sinusoidal#[0-9a-f]{8}$/);
  assert.match(sphericalSin?.proj4 ?? '', /\+proj=sinu .*\+R=6371007\.181/);
  assert.throws(() => parseCFGridMapping({ grid_mapping_name: 'rotated_latitude_longitude' }), /Unsupported CF grid_mapping_name/);

  // NetCDF4 with int16 packed values and a CF grid_mapping variable resolves CRS, storageDtype, and runtime dtype even when variables filter omits crs.
  const ncPath = join(dir, 'projected-etrs.nc');
  const nc = new h5.File(ncPath, 'w');
  nc.create_dataset({ name: 'y', data: [6652000, 6651000], dtype: '<d' });
  scale(nc.get('y'), 'y', 0);
  nc.get('y').create_attribute('standard_name', 'projection_y_coordinate');
  nc.get('y').create_attribute('units', 'm');
  nc.create_dataset({ name: 'x', data: [500000, 501000, 502000], dtype: '<d' });
  scale(nc.get('x'), 'x', 1);
  nc.get('x').create_attribute('standard_name', 'projection_x_coordinate');
  nc.get('x').create_attribute('units', 'm');
  nc.create_dataset({ name: 'crs', data: new Int32Array([0]), shape: [], dtype: '<i' });
  nc.get('crs').create_attribute('grid_mapping_name', 'transverse_mercator');
  nc.get('crs').create_attribute('crs_wkt', wkt3067);
  nc.create_dataset({ name: 'biomass', data: new Int16Array([10, 20, -9999, 30, 40, 50]), shape: [2, 3], dtype: '<h' });
  nc.get('biomass').create_attribute('_Netcdf4Coordinates', new Int32Array([0, 1]), [2], '<i');
  nc.get('biomass').create_attribute('grid_mapping', 'crs: y x');
  nc.get('biomass').create_attribute('scale_factor', new Float64Array([0.1]), [1], '<d');
  nc.get('biomass').create_attribute('_FillValue', new Int16Array([-9999]), [1], '<h');
  nc.close();

  const projectedBytes = await readFile(ncPath);
  const session = await openNetCDF(projectedBytes, { h5, scratchDir: dir, variables: ['biomass'] });
  try {
    assert.equal(session.crs, 'EPSG:3067');
    const biomass = session.variables.get('biomass');
    assert.equal(biomass.crs, 'EPSG:3067');
    assert.equal(biomass.storageDtype, 'int16');
    assert.equal(biomass.dtype, 'float64');
    assert.deepEqual(biomass.dims, ['y', 'x']);
    assert.deepEqual(biomass.shape, [2, 3]);
  } finally {
    session.dispose();
  }

  // Array binary operations reject mismatched CRSs and preserve matching CRSs.
  const a3067 = await createDataArray({ name: 'a', dims: ['y', 'x'], shape: [2, 2], values: new Float32Array([1, 2, 3, 4]), attrs: { crs: 'EPSG:3067' } });
  const b3035 = await createDataArray({ name: 'b', dims: ['y', 'x'], shape: [2, 2], values: new Float32Array([1, 1, 1, 1]), attrs: { crs: 'EPSG:3035' } });
  const b3067 = await createDataArray({ name: 'b2', dims: ['y', 'x'], shape: [2, 2], values: new Float32Array([2, 2, 2, 2]), attrs: { crs: 'EPSG:3067' } });
  let prod;
  try {
    await assert.rejects(multiplyArrays(a3067, b3035), /matching grid CRSs/);
    prod = await multiplyArrays(a3067, b3067);
    assert.equal(prod.attrs.crs, 'EPSG:3067');
  } finally {
    prod?.dispose();
    a3067.dispose();
    b3035.dispose();
    b3067.dispose();
  }
});

test('polyfills Symbol.dispose, Symbol.asyncDispose, SuppressedError and DisposableStack before jax-js and dlm-js evaluate (Safari)', async () => {
  for (const distFile of ['dlm.js', 'ndarray.js', 'index.js', 'embedded.js']) {
    const code = await readFile(new URL(`../dist/${distFile}`, import.meta.url), 'utf8');
    const polyIdx = code.indexOf('./dispose-polyfill.js');
    assert.ok(polyIdx >= 0, `${distFile} must import ./dispose-polyfill.js`);
    for (const ext of ['dlm-js', '@hamk-uas/jax-js-nonconsuming', 'h5wasm']) {
      const extIdx = code.indexOf(`"${ext}"`);
      assert.ok(extIdx < 0 || polyIdx < extIdx, `${distFile} must import ./dispose-polyfill.js before ${ext}`);
    }
  }

  const { execFileSync } = await import('node:child_process');
  const script = `
    // Simulate Safari / WebKit where Symbol lacks dispose/asyncDispose and globalThis lacks DisposableStack/SuppressedError.
    const OrigSymbol = globalThis.Symbol;
    const SafariSymbol = function Symbol(description) { return OrigSymbol(description); };
    for (const key of Reflect.ownKeys(OrigSymbol)) {
      if (key === 'dispose' || key === 'asyncDispose' || key === 'length' || key === 'name' || key === 'prototype') continue;
      const desc = Object.getOwnPropertyDescriptor(OrigSymbol, key);
      if (desc) Object.defineProperty(SafariSymbol, key, desc);
    }
    Object.defineProperty(SafariSymbol, 'prototype', { value: OrigSymbol.prototype, writable: false, enumerable: false, configurable: false });
    globalThis.Symbol = SafariSymbol;
    delete globalThis.DisposableStack;
    delete globalThis.AsyncDisposableStack;
    delete globalThis.SuppressedError;
    delete globalThis.Float16Array;

    if ('dispose' in Symbol) throw new Error('Expected Symbol.dispose to be absent before import');

    const dlm = await import('./dist/dlm.js');
    const ndarray = await import('./dist/ndarray.js');
    const { createTimeAxis } = await import('./dist/temporal.js');

    if (typeof Symbol.dispose !== 'symbol') throw new Error('Symbol.dispose was not polyfilled');
    if (typeof Symbol.asyncDispose !== 'symbol') throw new Error('Symbol.asyncDispose was not polyfilled');
    if (typeof globalThis.DisposableStack !== 'function') throw new Error('DisposableStack was not polyfilled');
    if (typeof globalThis.AsyncDisposableStack !== 'function') throw new Error('AsyncDisposableStack was not polyfilled');
    if (typeof globalThis.SuppressedError !== 'function') throw new Error('SuppressedError was not polyfilled');

    // Verify jax-js array creation + spatial reduction (uses [Symbol.dispose] internally during tracing/execution).
    const arr = await ndarray.createDataArray({ name: 'x', dims: ['lat', 'lon'], shape: [2, 2], values: new Float64Array([1, 2, 3, 4]) });
    const summed = await ndarray.sumSpatial(arr, [0, 1]);
    const vals = await summed.toTypedArray();
    arr.dispose();
    summed.dispose();
    if (vals[0] !== 10) throw new Error('Unexpected sumSpatial result: ' + vals[0]);

    // Verify dlm-js linear trend fitting (uses transpiled using / [Symbol.dispose] on jax-js arrays).
    const times = Float64Array.from([0, 1, 2, 3, 4], d => Date.UTC(2020, 0, 1 + d));
    const trend = await dlm.fitLinearTrend({
      width: 1,
      axis: createTimeAxis(times),
      values: Float64Array.from([1, 2, 3, 4, 5]),
      attrs: { units: 'ppm' },
    });
    if (trend.series.values.length !== 5 || !Number.isFinite(trend.series.values[4])) {
      throw new Error('Unexpected fitLinearTrend output');
    }

    // Verify DisposableStack reverse-order disposal and SuppressedError chaining.
    const order = [];
    const stack = new globalThis.DisposableStack();
    stack.defer(() => order.push('first'));
    stack.use({ [Symbol.dispose]() { order.push('second'); } });
    stack[Symbol.dispose]();
    if (order.join(',') !== 'second,first') throw new Error('Wrong disposal order: ' + order.join(','));

    const errStack = new globalThis.DisposableStack();
    errStack.defer(() => { throw new Error('outer'); });
    errStack.defer(() => { throw new Error('inner'); });
    let caught;
    try { errStack.dispose(); } catch (e) { caught = e; }
    if (!caught || caught.name !== 'SuppressedError' || caught.error?.message !== 'outer' || caught.suppressed?.message !== 'inner') {
      throw new Error('SuppressedError chaining failed');
    }

    console.log('SAFARI_POLYFILL_OK');
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  });
  assert.match(out, /SAFARI_POLYFILL_OK/);
});
