# Charts

A chart shows a query's result as a picture: a **Bar**, **Line**, **Area**, **Scatter** or **Pie** chart. Use it to see a trend or compare totals without leaving {applet.database}.

## Chart a result

Run a query, then press **Chart** on the result's toolbar, or choose **Chart the result** in the command palette. A **Chart** tab opens among the result tabs, set up from the columns' types: dates or names along the X axis, numbers as the series.

**Show** switches between the **Chart** and its **Data**.

<DocsScreenshot name="chart" alt="A query tab on local.sqlite with SELECT status, total FROM orders, and its Chart tab: a bar chart of the sum of total for each status, with the chart type, X axis and series settings beside it" caption="A chart of a query's result" light-only />

## Change the chart

- **Chart type**: bar, line, area, scatter or pie.
- **X axis**: the column along the bottom.
- The series: the columns to plot, with **Add series**, and an **Aggregation** for each (**None**, **Sum**, **Average** or **Count**).
- **Suggest a chart** starts again from what fits the result.

**Save chart with the query** keeps the chart's settings in the [saved query](./history.md), so it comes back the next time you run it.

## Export and copy

**Export** saves the chart as an SVG or PNG file. **Copy** puts it on the clipboard as an image, or its data as tab-separated text to paste into a spreadsheet.

A chart draws at most 50,000 points: {brand} thins out a longer result. Past 1,000 categories, the rest are added up as **Other**.
