(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.IndustryHeatCompare = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function finite(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  /**
   * Align one history series to an event date and keep T+0 at 100.
   * Missing dates are not filled: a point only exists where the source has a row.
   */
  function alignEventWindow(history, anchorDate, horizon) {
    const empty = {
      anchorDate: anchorDate || null,
      anchorIndex: -1,
      base: null,
      points: [],
      available: -1,
      requestedHorizon: horizon,
      complete: false,
    };
    if (!Array.isArray(history) || !history.length || !anchorDate) return empty;
    if (history[0] && history[0].date && history[0].date > anchorDate) return empty;

    let anchorIndex = history.findIndex(row => row && row.date >= anchorDate && finite(row.basket));
    if (anchorIndex < 0) return empty;

    const base = history[anchorIndex].basket;
    const lastIndex = horizon == null
      ? history.length - 1
      : Math.min(history.length - 1, anchorIndex + Math.max(0, horizon));
    const points = [];
    for (let index = anchorIndex; index <= lastIndex; index += 1) {
      const row = history[index];
      if (!row || !finite(row.basket)) continue;
      points.push({
        t: index - anchorIndex,
        date: row.date,
        value: row.basket / base * 100,
        basket: row.basket,
        drawdown: row.drawdown,
        pb: row.pb_median,
        pe: row.pe_positive_median,
        profit: row.profit_growth_1y,
      });
    }

    return {
      anchorDate: history[anchorIndex].date,
      anchorIndex,
      base,
      points,
      available: points.length ? points[points.length - 1].t : -1,
      requestedHorizon: horizon,
      complete: horizon == null || (points.length > 0 && points[points.length - 1].t >= horizon),
    };
  }

  function pointAt(series, t) {
    if (!series || !Array.isArray(series.points)) return null;
    return series.points.find(point => point.t === t) || null;
  }

  return {alignEventWindow, pointAt};
});
