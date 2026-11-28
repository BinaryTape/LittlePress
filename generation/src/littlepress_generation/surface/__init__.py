"""What Flow and Fixed surfaces both need to compile, validate and gate a bundle.

Flow (Chat Widget) and Fixed (paged print) diverge at layout: a fixed page has a
grid, a canvas and a page format, and a Widget has none of that. Everything on
this side of that line -- the catalog and style-pack versions a bundle is stamped
with, structural and data-shape validation, the QA pass and the publish gate --
is identical for both, so it lives here rather than inside either workflow.
"""
