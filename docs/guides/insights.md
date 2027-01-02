---
title: Insights
description: Build no-code dashboards from your live data using panels and global variables.
sidebar:
  order: 8
---

Insights is the built-in module for building analytics dashboards from data already in CairnCMS. It is reached from the chart icon in the module bar.

A dashboard is a drag-and-drop canvas of **panels**. Each panel is a small unit of analytics or interaction: a list of records, an aggregate metric, a time-series chart, or a global variable that other panels can read. Dashboards run against the live database, so the values reflect whatever the data looks like at the moment the panel is rendered.

## Dashboards

Dashboards are created from the Insights overview page. Each dashboard has a name, an icon, an accent color, and an optional note. From there, the dashboard area is a grid you can drag panels onto.

To create a dashboard:

1. Open Insights from the module bar.
2. Click the create button in the page header.
3. Set the name, icon, and any other metadata.
4. Save.

To add a panel:

1. Open the dashboard.
2. Click the edit button in the page header.
3. Click the create-panel button.
4. Choose a panel type from the grid in the drawer. Each tile shows a preview of the panel.
5. Configure the panel options.
6. Confirm to add the panel to the grid.
7. Save the dashboard.

Panels can be repositioned and resized on the grid. Each panel stores its position (`position_x`, `position_y`) and size (`width`, `height`) on the dashboard.

Insights uses two system collections: `directus_dashboards` (the dashboard records) and `directus_panels` (the panel records inside them). Permissions are set on each separately under **Settings > Roles & Permissions**:

- The Insights module appears in the module bar for any user with read access on `directus_dashboards`.
- Dashboards and their panels only load when the user has read access on both `directus_dashboards` and `directus_panels`.
- Creating, editing, or deleting panels requires the matching action permissions on `directus_panels`. Creating dashboards requires create permission on `directus_dashboards`.
- Duplicating a dashboard requires create permission on `directus_dashboards`, and on `directus_panels` when the dashboard has panels.
- Exporting dashboards requires read access on both collections. Importing dashboards is limited to administrators.

For a role to use Insights at all, it needs read on both collections. For full editing, grant create, update, and delete on both.

## Manage dashboards

The Insights overview lists every dashboard you can read.

- **Find** — type in the search box in the page header to filter the list by name.
- **Sort** — click the **Name** column header to sort by name. Click it again to reverse the order.
- **Select** — use the checkboxes to select dashboards. The page header then shows export and delete buttons for the selection.
- **Duplicate** — open the dashboard's row menu and choose **Duplicate Dashboard** to copy it and the panels you can read.
- **Delete** — choose **Delete Dashboard** from the row menu, or select dashboards and use the delete button in the page header. Deleting a dashboard also deletes its panels.

### Copy dashboards to another project

Make sure the target project has the collections and fields your panels use. You need administrator access in that project.

1. In the Insights overview, open a dashboard's row menu and choose **Export Dashboard**. To export several, select them and click the export button in the page header. The browser downloads a JSON file with the dashboards and the panels you can read.
2. In the target project's Insights overview, open **Import** in the sidebar, choose the downloaded JSON file and click **Start Import**.

Open the new dashboards and check that the panels show the data you expect.

### Comment on a dashboard

Open **Comments** in the dashboard sidebar. Write your comment and click **Submit**. To mention someone, type `@` and select their name.

## Panel types

CairnCMS ships eleven built-in panel types.

### Label

Header text that helps visually group other panels. Labels do not query data themselves.

- **Label** — the text to display
- **Text Wrap** — how the text wraps, from normal wrapping to no wrapping or preserved line breaks
- **Color** — the text color
- **Text Align**, **Font Weight**, **Font Style**, **Font** — the text styling
- **Font Size** — Small, Medium, Large, or Auto. Auto is the default and sizes the text to fill the panel

### List

A sortable, filterable list of items from a collection.

- **Collection** — the source collection
- **Limit** — maximum number of items to show
- **Sort Field** — which field to order by
- **Sort Direction** — ascending or descending
- **Display Template** — how each list item is rendered (supports field references and free text)
- **Filter** — restricts which items are considered

Use this for ranked or filtered subsets: top sellers, recent orders, items needing review, and so on.

### Metric

A single aggregate value calculated across a field.

- **Collection** — the source collection
- **Field** — the field to aggregate
- **Aggregate Function** — see [Aggregate functions](#aggregate-functions)
- **Sort Field** — used by First and Last
- **Filter** — restricts which items are aggregated

Count without a field counts the matching items.

The display side has options for formatting the result:

- **Prefix** and **Suffix** — text shown before and after the value
- **Style** — Decimal, Currency, Percent, or Unit. Currency and Unit use the **Unit** option for the currency code or unit, such as `EUR` or `kilometer`
- **Notation** — Standard, Scientific, Engineering, or Compact. Compact shortens large numbers the way the viewer's language does, so 2,000 shows as 2K in English. Some languages only shorten larger numbers
- **Minimum Decimals** and **Maximum Decimals** — the range of decimal places shown
- **Conditional Styles** — change the color when the value matches an operator and value. A rule without a value, or a result with no value, never matches
- **Text Align**, **Font Weight**, **Font Style**, **Font**, **Font Size** — the text styling. Auto is the default font size and fills the panel

Numbers are formatted for the language of the person viewing the dashboard.

### Metric List

The top groups of a collection, ranked by an aggregate, with a bar showing each value relative to the largest.

- **Collection** — the source collection
- **Limit** — how many groups to show, 5 by default
- **GroupBy Field** — the field to group by
- **Aggregated Field** — the field to aggregate. Leave it empty with Count to count the items in each group
- **Aggregate Function** — Count, Count (Distinct), Average, Average (Distinct), Sum, or Sum (Distinct)
- **Sort Direction** — descending shows the largest groups first
- **Filter** — restricts which items are considered

Metric List has the same Prefix, Suffix, Style, Notation, decimal and Conditional Styles options as Metric.

### Time Series

A line graph of an aggregate value over time.

- **Collection** — the source collection
- **Date Field** — the time field on the x-axis (a date, datetime, or timestamp field)
- **Date Range** — the time window to display
- **Group Precision** — the bucket size (days, weeks, months, and so on)
- **Group Aggregation** — see [Aggregate functions](#aggregate-functions)
- **Value Field** — the field to aggregate
- **Color**, **Curve Type**, **Fill Type** — styling
- **Show X-axis** / **Show Y-axis** — toggle axis visibility
- **Min Value** / **Max Value** / **Value Decimals** — y-axis bounds and formatting
- **Filter** — restricts which items are considered

The collection must have at least one date, datetime, or timestamp field for this panel to work. Custom ranges accept values like `3 years`, `1 month`, `2 weeks`, `5 days`.

### Bar Chart

A bar or column chart of an aggregate value across groups.

- **Collection** - the source collection
- **X-Axis** - the field to group by. Any field type works
- **Y-Axis** - the field the aggregate runs over. Most functions require a numeric field. `count` can use any field
- **Function** - see [Aggregate functions](#aggregate-functions)
- **Horizontal** - draw horizontal bars instead of vertical columns
- **Value Decimals** - number of decimals on the rendered y-axis values
- **Color** - default bar color
- **Show Axis Labels** - which axis labels to display
- **Show Data Label** - render the aggregate value on each bar
- **Conditional Fill** - recolor bars based on a per-axis operator and value. Available X-axis operators depend on the X-axis field type. Nonnumeric X-axis fields expose `=`, `!=`, `contains`, `ncontains`, `starts_with`, `nstarts_with`, `istarts_with`, `nistarts_with`, `ends_with`, `nends_with`, `iends_with`, `niends_with`. The `i` operators ignore case. Numeric X-axis fields expose `=`, `!=`, `>`, `>=`, `<`, `<=`. Y-axis comparisons always use `=`, `!=`, `>`, `>=`, `<`, `<=`. A numeric rule without a value, or a result with no value, never matches
- **Filter** - restricts which items are considered

### Line Chart

Plot individual values, or compare totals, averages and counts across the values of a field.

- **Collection** - the source collection
- **X-Axis** - the field along the bottom of the chart
- **Y-Axis** - the numeric field to plot. Leave it empty with Count to count the items
- **Aggregation** - None plots each item's value. Choose an aggregate function to combine the values at each X-Axis position. See [Aggregate functions](#aggregate-functions)
- **Series Grouping** - after choosing an aggregate function, choose a field to draw a separate line for each of its values
- **Filter** - restricts which items are considered
- **Value Decimals** - number of decimals on the rendered values
- **Color** - line color
- **Min Value**, **Max Value** - optional fixed bounds for the y-axis
- **Curve Type** - smooth, straight, or step-line
- **Fill Type** - gradient, solid, or disabled
- **Show Axis Labels**, **Show Tooltip Marker**, **Show Legend** - axis label, tooltip marker and legend visibility

For example, to chart the average temperature for each day in a collection of weather readings, with one line for each weather station, set X-Axis to the reading's date field, Y-Axis to its temperature, Aggregation to Average, and Series Grouping to its station.

### Pie Chart

A pie or donut chart showing the distribution of an aggregate across the distinct values of a single field.

- **Collection** - the source collection
- **Field** - the single field that is both grouped and aggregated
- **Function** - aggregate to apply. `count` is the default. `avg`, `sum`, `min`, `max` are only available when the selected field is numeric
- **Donut** - render a donut hole in the center of the chart
- **Show Labels** - render slice labels
- **Legend** - none, right, or bottom
- **Value Decimals** - number of decimals on the rendered values
- **Color** - the base color. The panel derives a monochromatic palette from this color by walking the LAB lightness axis, so each slice gets a distinct variant
- **Conditional Fill** - recolor slices based on an operator and value. Available operators depend on the selected field type. Numeric fields expose `=`, `!=`, `>`, `>=`, `<`, `<=`. String fields expose `=`, `!=`, `contains`, `ncontains`, `starts_with`, `nstarts_with`, `istarts_with`, `nistarts_with`, `ends_with`, `nends_with`, `iends_with`, `niends_with`. The `i` operators ignore case. String comparisons match against the underlying group label, not the aggregate count. A numeric rule without a value, or a result with no value, never matches
- **Filter** - restricts which items are considered

### Meter

A radial-bar gauge of an aggregate value against a maximum.

- **Collection** - the source collection
- **Field** - the field the aggregate runs over
- **Function** - aggregate to apply. `count` is the default. `countDistinct`, `avg`, `avgDistinct`, `sum`, `sumDistinct`, `min`, `max` are only enabled when the selected field is numeric
- **Max** - the value the gauge fills to. The displayed percentage is the aggregate divided by Max
- **Size** - Full Circle or Half Circle
- **Stroke Width** - Thin, Medium, or Broad
- **Color** - default gauge color
- **Rounded Stroke** - round the gauge stroke caps
- **Show Percentage** - show the percentage inside the gauge, on by default
- **Conditional Fill** - recolor the gauge based on an operator and a percentage value. A rule without a value, or a result with no value, never matches
- **Filter** - restricts which items are considered

### Global Variable

Stores a variable that other panels on the same dashboard can reference.

- **Variable Key** — the name to reference in other panels
- **Type** — the data type (string, integer, datetime, and so on)
- **Default Value**
- **Interface** — the editing widget shown on the dashboard
- **Options** — interface-specific options

The panel itself renders as an editable interface inside the dashboard. Editing the value re-runs every panel that references the variable.

### Global Relational Variable

Like Global Variable, but the value is one or more item IDs from a collection.

- **Variable Key** — the name to reference in other panels
- **Collection** — the collection to pick items from
- **Multiple** — allow selecting more than one item
- **Limit** — cap on the number of items selectable
- **Display Template** — how items are shown in the picker
- **Filter** — restricts which items are selectable

Useful for dashboards that need to filter every other panel by a chosen entity, for example, picking a customer at the top of the dashboard and having every other panel show data only for that customer.

## Aggregate functions

Metric and Time Series panels both use aggregate functions to reduce a field of values to one number per result or per time bucket.

- **Count** — number of items
- **Count (Distinct)** — number of unique values
- **Average** — mean of values
- **Average (Distinct)** — mean of unique values
- **Sum** — total of values
- **Sum (Distinct)** — total of unique values
- **Minimum** — lowest value
- **Maximum** — highest value
- **First** — the first item, by sort
- **Last** — the last item, by sort

First, Last, Minimum, and Maximum are not aggregates in the strict mathematical sense, but they appear in this list because they reduce a set of items to one.

Not every function works on every field type. Average, for example, requires a numeric field. Functions that cannot be applied to the selected field are disabled in the field selector.

## Variables in panel options

Global Variable and Global Relational Variable panels expose values that other panels can reference using double-mustache syntax:

```
{{ your_variable_key }}
```

Variable references work inside any panel option that accepts data values, including filter rules, display templates, prefixes and suffixes, and other configuration fields.

The variable's data type must match where it is used. Passing a string into a place that expects a datetime will not work.

## Auto-refresh

Each dashboard has an auto-refresh setting in the sidebar. When set, the dashboard re-runs all of its panels at the configured interval which is useful for monitoring views that should stay current without a manual reload.

The refresh interval is local to your current session. It is not saved on the dashboard and is not shared with other users.

## Where to go next

- [Permissions](/docs/guides/permissions/) covers how to scope which roles can see, create, or edit dashboards.
- [Data model](/docs/guides/data-model/) covers how to design collections so they are easy to aggregate and chart.
