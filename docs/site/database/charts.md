# Charts

A chart shows a query's result as a picture: a **Bar**, **Line**, **Area**, **Scatter** or **Pie** chart. Use it to see a trend or compare totals without leaving {applet.database}.

## Chart a result

Run a query, then press **Chart** on the result's toolbar, or choose **Chart the result** in the command palette. A **Chart** tab opens among the result tabs, set up from the columns' types: dates or names along the bottom, numbers as the height.

**Show** switches between the **Chart** and its **Data**.

<DocsScreenshot name="chart" alt="A query tab on local.sqlite with SELECT status, total FROM orders, and its Chart tab: a bar chart of the sum of total for each status, with the chart type, Along the bottom and Height settings at its right" caption="A chart of a query's result" light-only />

## Change the chart

The settings sit at the right of the chart:

- **Chart type**: bar, line, area, scatter or pie.
- **Along the bottom**: the column along the bottom.
- **Height**: the columns to plot, with **Add series**, and **Combine rows with** for them all (**None**, **Sum**, **Average** or **Count**).
- **Suggest a chart** starts again from what fits the result.

**Save chart with the query**, in the chart's **···** menu, keeps the chart's settings in the [saved query](./history.md), so it comes back the next time you run it.

## Export and copy

**Save as an image…**, under the settings, saves the chart as a PNG file. The chart's **···** menu also saves it as SVG, and copies it to the clipboard as an image, or its data as tab-separated text to paste into a spreadsheet.

A chart draws at most 50,000 points: {brand} thins out a longer result. Past 1,000 categories, the rest are added up as **Other**.
