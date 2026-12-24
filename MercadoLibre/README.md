# MercadoLibre Price Tracker

[Install](https://github.com/nathanredblur/GreasyForkScripts/raw/main/MercadoLibre/PriceTracker.user.js)

- **Cart**: opening your cart tracks all its products and shows the last change and the lowest price next to each one.
- **Product page**: "+ Track price" adds that product.
- **Tracked prices** button (bottom left): all the products with their last change, lowest and highest price and history.
- **Daily check**: once a day it reads your cart and the page of each product that isn't in it, and notifies you when a price drops.

Prices are per unit and exclude coupons and shipping. Everything is stored in the userscript manager, in your browser.

## When the daily check runs

A userscript only runs while a page it matches is open, so by default the check needs a MercadoLibre tab. To run it from any tab, in Tampermonkey open the script's **Settings** tab and add `https://*/*` to **User matches**. Outside MercadoLibre the script only runs the daily check and shows nothing. Nothing runs while the browser is closed.

The check uses your MercadoLibre session. If MercadoLibre asks for a verification, the check stops and tries again after 3 hours.
