# iiiimage grid

A separate, local 1,000-plot generative image canvas. Each 100×100 plot can be
prompted individually. Generated plots use up to eight surrounding plots as
spatial outpainting references for Gemini 3.1 Flash Image.

## Run locally

```bash
npm install
cp .env.example .env.local
# Add GEMINI_API_KEY to .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Generated images and metadata are stored in `data/` and remain local. For a plot
with neighbors, the app assembles a same-scale collar from the inward edge and
corner regions of all eight surrounding plots, asks Gemini to generate the
missing center as one continuous scene, and crops the center from Gemini's
result. No feathering, blurring, alpha blending, or pixel-level seam repair is
applied.

This is semantic continuation rather than a hard pixel-constrained mask. The
model often carries scene structure across plots, but it cannot guarantee a
perfect seam—especially when surrounding plots imply incompatible geometry or
when exact lines and perspective must meet on several sides at once.
