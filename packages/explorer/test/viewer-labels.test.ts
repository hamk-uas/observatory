import { describe, expect, it } from 'vitest';
import { explorerMessages, locales, type Locale } from '../src/i18n';
import { colorThemeLabels } from '../src/theme';
import { uncertaintyFormatLabels } from '../src/uncertainty-format';
import { viewerTimeLabels } from '../src/viewer/time-labels';
import { addLayerLabels, layerInfoLabels, metadataFixLabels, rasterLegendLabels, samplingLabels, seriesDownloadLabels, viewerNoticeLabels } from '../src/viewer/viewer-labels';

const leaves = (value: unknown, path = ''): [string, string][] => typeof value === 'string' ? [[path, value]]
  : Object.entries(value as object).flatMap(([key, entry]) => leaves(entry, path ? `${path}.${key}` : key));
const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(match => match[0]).sort();

const translated: Record<string, (locale: Locale) => unknown> = {
  chart: locale => viewerTimeLabels[locale].chart,
  aggregation: locale => viewerTimeLabels[locale].aggregation,
  drawing: locale => viewerTimeLabels[locale].drawing,
  mapFrames: locale => viewerTimeLabels[locale].mapFrames,
  legend: locale => rasterLegendLabels[locale],
  layerInfo: locale => layerInfoLabels[locale],
  metadataFix: locale => metadataFixLabels[locale],
  notices: locale => viewerNoticeLabels[locale],
  sampling: locale => samplingLabels[locale],
  seriesDownload: locale => seriesDownloadLabels[locale],
  theme: locale => colorThemeLabels[locale],
  uncertaintyFormat: locale => uncertaintyFormatLabels[locale],
  overlay: locale => explorerMessages[locale].overlay,
  workspace: locale => explorerMessages[locale].workspace,
  embedded: locale => explorerMessages[locale].embedded,
};

describe('viewer texts', () => {
  it.each(Object.keys(translated))('%s has Finnish and Swedish texts with the English placeholders', name => {
    const english = new Map(leaves(translated[name]!('en')));
    for (const locale of ['fi', 'sv'] as const) {
      const texts = leaves(translated[name]!(locale));
      expect(texts.map(([path]) => path).sort()).toEqual([...english.keys()].sort());
      for (const [path, text] of texts) {
        expect(text, `${locale}: ${name}.${path}`).not.toBe(english.get(path));
        expect(placeholders(text), `${locale}: ${name}.${path}`).toEqual(placeholders(english.get(path)!));
      }
    }
  });

  it('contains no characters lost to a wrong encoding', () => {
    const texts = locales.flatMap(locale => [explorerMessages, viewerTimeLabels, addLayerLabels, layerInfoLabels, metadataFixLabels,
      rasterLegendLabels, samplingLabels, seriesDownloadLabels, viewerNoticeLabels, colorThemeLabels, uncertaintyFormatLabels].flatMap(set => leaves(set[locale]).map(([path, text]) => [`${locale}: ${path}`, text] as const)));
    for (const [path, text] of texts) expect(text, path).not.toMatch(/\p{L}\?\p{L}|\uFFFD|Ã./u);
  });

  it('translates all DLM linear-trend and dlm-trend labels across en, fi, and sv', () => {
    const trendKeys = [
      'linearTrend', 'dlmTrend', 'dlmComponent', 'dlmComponentLevel', 'dlmComponentSlope',
      'dlmComponentLevelSeasonal', 'dlmComponentSeasonal', 'dlmTrendSlopeName', 'dlmTrendSeasonalName',
      'dlmSeasonalName', 'dlmHarmonics', 'dlmHarmonics3', 'dlmHarmonics2', 'dlmHarmonics1', 'dlmHarmonics0',
      'dlmHarmonicsCount', 'dlmArOrder', 'dlmAr2', 'dlmAr1', 'dlmAr0', 'dlmArCount',
      'dlmPeriodDays', 'dlmPeriodAutoPlaceholder', 'dlmForecastDays',
      'dlmAdvancedParams', 'dlmTransferFrom', 'dlmTransferNone', 'dlmProcessGrouping',
      'dlmGroupingTied', 'dlmGroupingPerHarmonic', 'dlmGroupingFree', 'dlmGroupingCustom',
      'dlmProcessGroups', 'dlmFixedProcessStd', 'dlmFixedArCoeffs',
      'dlmTrendHint', 'dlmForecastNotice', 'invalidDlmOptions',
      'seriesInput', 'trendStartDate', 'trendEndDate',
      'trendObsNoise', 'trendObsNoiseAuto', 'trendObsNoiseInput', 'trendObsNoiseResiduals',
      'trendObsNoiseFixed', 'trendFixedObsStd',
      'linearTrendHint', 'invalidTrendRange',
      'multiscaleLevel', 'leftMultiscaleLevel', 'rightMultiscaleLevel',
      'multiscaleChoose', 'multiscaleLevelHint',
    ] as const;
    for (const key of trendKeys) {
      expect(addLayerLabels.fi[key], `fi.${key}`).not.toBe(addLayerLabels.en[key]);
      expect(addLayerLabels.sv[key], `sv.${key}`).not.toBe(addLayerLabels.en[key]);
      expect(placeholders(addLayerLabels.fi[key]!)).toEqual(placeholders(addLayerLabels.en[key]!));
      expect(placeholders(addLayerLabels.sv[key]!)).toEqual(placeholders(addLayerLabels.en[key]!));
      expect(addLayerLabels.fi[key]!.length).toBeGreaterThan(0);
      expect(addLayerLabels.sv[key]!.length).toBeGreaterThan(0);
    }
  });
});
