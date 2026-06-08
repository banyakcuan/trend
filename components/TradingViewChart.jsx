"use client";

import { useEffect, useMemo, useRef } from "react";

function tvIntervalFromTf(tf) {
  if (!tf) return "5";
  if (tf.endsWith("m")) return tf.replace("m", "");
  if (tf.endsWith("h")) return String(Number(tf.replace("h", "")) * 60);
  if (tf.endsWith("d")) return "D";
  return "5";
}

function cleanSymbol(symbol = "BTCUSDT") {
  return String(symbol || "BTCUSDT")
    .replace("BINANCE:", "")
    .replace("/", "")
    .replace(":USDT", "")
    .replace(".P", "")
    .toUpperCase();
}

function displayFuturesSymbol(symbol = "BTCUSDT") {
  const base = cleanSymbol(symbol).replace("USDT", "");
  return `${base}/USDT`;
}

function formatPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  if (n >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (n >= 100) return n.toLocaleString(undefined, { maximumFractionDigits: 3 });
  if (n >= 1) return n.toLocaleString(undefined, { maximumFractionDigits: 5 });
  return n.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

export default function TradingViewChart({ symbol = "BTCUSDT", tf = "5m", price }) {
  const widgetRef = useRef(null);

  const tvSymbol = useMemo(() => `BINANCE:${cleanSymbol(symbol)}.P`, [symbol]);
  const displaySymbol = useMemo(() => displayFuturesSymbol(symbol), [symbol]);
  const displayPrice = formatPrice(price);

  useEffect(() => {
    const widget = widgetRef.current;
    if (!widget) return;

    widget.innerHTML = "";

    const script = document.createElement("script");
    script.src = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
    script.async = true;

    // TradingView style kembali seperti versi 2.
    script.innerHTML = JSON.stringify({
      autosize: true,
      symbol: tvSymbol,
      interval: tvIntervalFromTf(tf),
      timezone: "Asia/Jakarta",
      theme: "dark",
      style: "1",
      locale: "en",

      backgroundColor: "#000000",
      gridColor: "rgba(0,0,0,0)",

      hide_top_toolbar: false,
      hide_side_toolbar: false,
      allow_symbol_change: true,
      save_image: false,
      calendar: false,
      support_host: "https://www.tradingview.com",

      hide_volume: true,
      hide_legend: true,

      studies: ["MASimple@tv-basicstudies"],
      studies_overrides: {
        "moving average.length": 15,
        "moving average.plot.color": "#ffd400",
        "moving average.plot.linewidth": 5,
        "Moving Average.length": 15,
        "Moving Average.plot.color": "#ffd400",
        "Moving Average.plot.linewidth": 5,
      },

      overrides: {
        "paneProperties.background": "#000000",
        "paneProperties.backgroundType": "solid",
        "paneProperties.vertGridProperties.color": "rgba(0,0,0,0)",
        "paneProperties.horzGridProperties.color": "rgba(0,0,0,0)",

        "paneProperties.legendProperties.showLegend": false,
        "paneProperties.legendProperties.showStudyArguments": false,
        "paneProperties.legendProperties.showStudyTitles": false,
        "paneProperties.legendProperties.showStudyValues": false,
        "paneProperties.legendProperties.showSeriesTitle": false,
        "paneProperties.legendProperties.showSeriesOHLC": false,
        "paneProperties.legendProperties.showBarChange": false,

        "scalesProperties.showLeftScale": false,
        "scalesProperties.showRightScale": true,
        "scalesProperties.lineColor": "rgba(255,255,255,0.22)",
        "scalesProperties.textColor": "#ffffff",

        "mainSeriesProperties.candleStyle.upColor": "#00ff00",
        "mainSeriesProperties.candleStyle.downColor": "#ff0000",
        "mainSeriesProperties.candleStyle.borderUpColor": "#00ff00",
        "mainSeriesProperties.candleStyle.borderDownColor": "#ff0000",
        "mainSeriesProperties.candleStyle.wickUpColor": "#00ff00",
        "mainSeriesProperties.candleStyle.wickDownColor": "#ff0000",
      },
    });

    widget.appendChild(script);

    return () => {
      widget.innerHTML = "";
    };
  }, [tvSymbol, tf]);

  return (
    <section className="chartShell">
      <div className="chartTopbar chartTopbarV2">
        <div className="chartTitleLine">
          <span className="chartSymbol">{displaySymbol}</span>
          {displayPrice && <span className="chartPrice">{displayPrice}</span>}
          <span className="liveDot">LIVE</span>
        </div>
        <div className="chartTf">TradingView • MA15 • {tf.toUpperCase()}</div>
      </div>

      <div className="tradingview-widget-container tvContainer">
        <div ref={widgetRef} className="tradingview-widget-container__widget tvWidget" />
      </div>
    </section>
  );
}
