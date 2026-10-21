import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import type { MetadataFixLabels, ViewerNoticeLabels } from '../labels';
import { isDataLayer, sourceCatalogHref, type CatalogLink, type ViewerFeature, type ViewerLayer } from './layers';
import { metadataRewriteWarning } from './metadata-rewrites';
import type { RasterMetadataRewrite } from './netcdf-client';
import type { useLayerViewer } from './useLayerViewer';

type Session = ReturnType<typeof useLayerViewer>['sessions']['value'][number];

/** One source's notice: a localized summary and, when the source is in a catalog, a link to its catalog node. */
export interface SourceNotice { key: string; title: string; message: string; catalogHref?: string; catalogPath?: readonly string[] }

/** What a source reported while loading: its warnings, whether parts failed, and its session-only metadata fixes. */
export interface SourceReport {
  warnings: readonly string[];
  failed: boolean;
  rewrites: readonly Pick<RasterMetadataRewrite, 'target'>[];
  compatibility: boolean;
}

export interface SourceNoticeLabels { notices: ViewerNoticeLabels; metadataFix: MetadataFixLabels }

// Library warnings that describe a viewer assumption about the source rather than a problem with it.
const viewerFix = /^(Emergency |Sampling period is taken from |CSV timestamps have no timezone;|CSV headers differ from )/;

/** The localized summary of a source report, or undefined when there is nothing to report. */
export function sourceNoticeMessage(report: SourceReport, labels: SourceNoticeLabels): string | undefined {
  if (!report.warnings.length && !report.rewrites.length && !report.compatibility) return undefined;
  if (report.rewrites.length) return `${report.failed ? `${labels.notices.failed} ` : ''}${metadataRewriteWarning(report.rewrites, report.compatibility, labels.metadataFix)}`;
  if (report.failed) return `${labels.notices.failed} ${labels.notices.unchanged}`;
  return report.compatibility || report.warnings.some(warning => viewerFix.test(warning)) ? labels.notices.fixed : labels.notices.warnings;
}

/** A session's report, copied so that later session changes do not alter a captured notice. */
export function sessionReport(session: Session): SourceReport {
  return {
    warnings: [...new Set([session.state.error, ...session.state.warnings, ...session.state.failures.map(failure => `${failure.id}: ${failure.message}`)].filter(Boolean))],
    failed: !!session.state.error || session.state.failures.length > 0,
    rewrites: session.state.rewrites.map(rewrite => ({ ...rewrite })),
    compatibility: !!session.state.raster?.compatibility,
  };
}

export interface SourceNoticeOptions {
  sources: () => readonly ViewerFeature[];
  layers: () => readonly ViewerLayer[];
  sessions: () => readonly Session[];
  rasterLoading: () => boolean;
  labels: () => SourceNoticeLabels;
  catalogLink?: () => CatalogLink | undefined;
}

/**
 * Notices about the sources a viewer has just added (or whose selected variables changed): each source's notice is
 * captured once its loading settles, so later activity does not reopen or reword it. Dismissing hides the notices until
 * another source or variable is added.
 */
export function useSourceNotices(options: SourceNoticeOptions): { notices: ComputedRef<SourceNotice[]>; dismissed: Ref<boolean>; dismiss: () => void } {
  const noticeHrefs = ref<string[]>([]);
  const capturing = ref(false);
  const dismissed = ref(false);
  const captured = ref<(SourceReport & { href: string; title: string; catalogHref?: string; catalogPath?: readonly string[] })[]>([]);
  watch(() => ({ hrefs: options.sources().map(source => source.href), selections: options.layers().filter(isDataLayer).flatMap(layer => {
    const source = options.sources().find(source => source.id === layer.featureId);
    return source ? [{ href: source.href, key: JSON.stringify([source.href, layer.variable]) }] : [];
  }) }), (next, previous) => {
    const added = new Set(next.hrefs.filter(href => !previous?.hrefs.includes(href)));
    for (const selection of next.selections) if (!previous?.selections.some(value => value.key === selection.key)) added.add(selection.href);
    if (added.size) {
      noticeHrefs.value = [...added];
      captured.value = [];
      dismissed.value = false;
      capturing.value = true;
    } else {
      noticeHrefs.value = noticeHrefs.value.filter(href => next.hrefs.includes(href));
      captured.value = captured.value.filter(notice => next.hrefs.includes(notice.href));
    }
  }, { immediate: true });
  const noticeSessions = computed(() => options.sessions().filter(session => noticeHrefs.value.includes(session.href)));
  watch(() => [noticeHrefs.value, noticeSessions.value.map(session => [session.state.status, session.state.error, session.state.warnings, session.state.failures, session.state.rewrites, session.state.raster?.compatibility]), options.rasterLoading()], () => {
    if (!capturing.value || dismissed.value) return;
    captured.value = noticeSessions.value.map(session => {
      const source = options.sources().find(source => source.href === session.href);
      return { href: session.href, title: session.state.title, ...sessionReport(session),
        catalogHref: sourceCatalogHref(source, options.catalogLink?.()), catalogPath: source?.catalogPath };
    });
    if (noticeSessions.value.length === noticeHrefs.value.length && noticeSessions.value.every(session => !['preparing', 'loading'].includes(session.state.status))
      && (!noticeSessions.value.some(session => session.state.raster) || !options.rasterLoading())) capturing.value = false;
  }, { immediate: true, deep: true });
  const notices = computed(() => captured.value.flatMap(notice => {
    const message = sourceNoticeMessage(notice, options.labels());
    return message ? [{ key: notice.href, title: notice.title, message, catalogHref: notice.catalogHref, catalogPath: notice.catalogPath }] : [];
  }));
  return { notices, dismissed, dismiss: () => { dismissed.value = true; capturing.value = false; } };
}
