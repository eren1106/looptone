# Styling gotchas (apps/ui)

## A fieldset's `<legend>` ignores the fieldset's `gap`

The browser draws a legend outside the fieldset's own layout, so `display: flex;
gap` on the fieldset spaces everything except the legend, which ends up touching
the content below. Space it with `margin-bottom` on the legend itself, matching
the group's gap. An `<h2>` heading inside a `<section>` doesn't have this
problem, so give that margin only to `legend`.

*The "Languages you listen to" title sat flush against its chips while "Artists
you like" was spaced correctly.*

## Children of `.main` need `flex-shrink: 0`

`.main` is a scrolling flex column. A child without `flex-shrink: 0` gets
squashed to fit the window height instead of making the page scroll.

*The Home search bar was squashed flat.*

## An override must come after the rule it overrides

A `@media` or `@container` block adds no specificity. When it sets the same
selector as a plain rule, whichever comes later in `styles.css` wins, so a
narrow-screen block placed above the base rules it means to change never
applies, and nothing says so. Put each override block at the end of its section,
after every rule it changes, and after adding one, confirm in the browser
(`getComputedStyle`) that the value really changed.

*The song table's narrow rules sat above `.song-num` and `.song-time`, so phone
rows kept the number and squashed every title; a later narrow-screen block
had also replaced the table's own column rules.*

## Check spacing by measuring it

In the browser, measure the distance between elements with
`getBoundingClientRect()` and compare it with the intended value. Screenshots
are scaled down and too small to show a missing 14px gap.
