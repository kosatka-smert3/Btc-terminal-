# BTC terminal backtest

**About 3 cycles.** This cannot prove an edge.

Evidence badge (monthly): **Unvalidated**. Config hash: `bde1ab3c3af042ad`. Generated 2026-12-27T06:33:42.943Z.

## Read this first

The 1, 7 and 14-day horizons were added after the 28-day gate returned zero passes (amendment A-18). No thresholds or weights were changed. The config hash is new.

There are 64 gates (16 signals × 4 horizons). At 5%, about 3.2 would be expected to pass by chance. The gate needs the whole 95% interval above 0, a one-sided 2.5% test, so the figure for that test alone is about 1.6. These assume no real relationship. The other two conditions should lower it, and related signals and horizons can pass or fail together. Gates passed in this run: 5.

Gates are chosen and measured on the same history, so gated results are in-sample. Only the forward log is out of sample. FRED figures are revised, not as first published.

## Inputs

| Series | Source | First | Last | Rows |
| --- | --- | --- | --- | --- |
| btc_close | Coin Metrics | 2010-07-18 | 2026-12-26 | 6006 |
| mvrv | Coin Metrics | 2010-07-18 | 2026-12-26 | 6006 |
| revenue | Coin Metrics | 2010-07-18 | 2026-12-26 | 6006 |
| walcl | FRED | 2009-01-07 | 2026-12-16 | 937 |
| wdtgal | FRED | 2009-01-07 | 2026-12-16 | 937 |
| rrp | FRED | 2009-12-04 | 2026-12-24 | 3324 |
| stablecoins | DefiLlama | 2017-11-29 | 2026-12-26 | 3315 |
| dgs2 | FRED | 2009-01-02 | 2026-12-22 | 4495 |
| dfii10 | FRED | 2009-01-02 | 2026-12-22 | 4495 |
| dxy | Yahoo | 2009-01-02 | 2026-12-24 | 4524 |
| hy_oas | FRED | 2023-12-26 | 2026-12-23 | 786 |
| vix | Yahoo | 2009-01-02 | 2026-12-24 | 4526 |
| vix3m | Yahoo | 2009-01-02 | 2026-12-24 | 4523 |
| sp500 | Yahoo | 2009-01-02 | 2026-12-24 | 4523 |
| nasdaq | Yahoo | 2009-01-02 | 2026-12-24 | 4523 |
| funding | Coinalyze OI-weighted (file) | 2026-09-22 | 2026-12-25 | 95 |
| oi | Coinalyze | 2022-11-17 | 2026-12-26 | 1501 |
| fng | alternative.me | 2018-02-01 | 2026-12-26 | 3247 |

## Gates by horizon

| Signal | Daily | Weekly | 14-day | Monthly |
| --- | --- | --- | --- | --- |
| mvrv | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 |
| mayer | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 |
| puell | IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | 95% interval not entirely above 0 |
| regime | votes | 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 |
| netliq | history 133 days, needs 730; IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | history 133 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | history 133 days, needs 730; IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 | history 133 days, needs 730; IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 |
| stablecoins | votes | 95% interval not entirely above 0 | votes | 95% interval not entirely above 0 |
| dgs2 | 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 |
| dfii10 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 |
| dxy | 95% interval not entirely above 0 | 95% interval not entirely above 0 | 95% interval not entirely above 0 | 95% interval not entirely above 0 |
| hy_oas | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 |
| vix | votes | 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 1 of 4 sub-periods; 95% interval not entirely above 0 |
| equity_trend | votes | 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 |
| funding | history 5 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 |
| oi_price | history 94 days, needs 730 | history 88 days, needs 730; 95% interval not entirely above 0 | history 81 days, needs 730; IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | history 67 days, needs 730; IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 |
| basis | history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 |
| fng | IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | IC positive in 2 of 4 sub-periods; 95% interval not entirely above 0 | 95% interval not entirely above 0 |

## Signals: start and score counts

| Signal | First read | -2 | -1 | 0 | +1 | +2 |
| --- | --- | --- | --- | --- | --- | --- |
| mvrv | 2010-08-03 | 342 | 920 | 3308 | 538 | 882 |
| mayer | 2013-11-29 | 61 | 495 | 1963 | 763 | 336 |
| puell | 2011-07-18 | 188 | 471 | 3266 | 1451 | 265 |
| regime | 2017-01-03 | 0 | 0 | 1769 | 706 | 1136 |
| netliq | 2024-02-08 | 0 | 21 | 105 | 7 | 0 |
| stablecoins | 2017-12-30 | 0 | 554 | 929 | 1801 | 0 |
| dgs2 | 2010-07-18 | 0 | 509 | 5138 | 359 | 0 |
| dfii10 | 2010-07-18 | 0 | 669 | 4881 | 456 | 0 |
| dxy | 2010-07-18 | 0 | 950 | 4372 | 684 | 0 |
| hy_oas | 2024-01-23 | 0 | 66 | 975 | 28 | 0 |
| vix | 2010-07-18 | 0 | 911 | 3210 | 1885 | 0 |
| equity_trend | 2010-07-18 | 0 | 957 | 289 | 4760 | 0 |
| funding | 2026-12-20 | 0 | 1 | 6 | 0 | 0 |
| oi_price | 2026-09-22 | 0 | 0 | 84 | 12 | 0 |
| basis | – | 0 | 0 | 0 | 0 | 0 |
| fng | 2018-02-02 | 0 | 331 | 2454 | 464 | 0 |

Manual values, pasted ETF flows and netflow: context only, Unvalidated, never used here.

## Signal results

| Name | Days ahead | n | Eff. n | IC | IC 95% | Sub-period IC | Hit | Hit 95% | Base | Signed return | Return 95% |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mvrv | 1 | 5988 | 4012 | -0.0525 | -0.0841 to -0.022 | -0.1072 / -0.0549 / -0.0291 / 0.0224 | 0.4705 | 0.4507 to 0.4899 | 0.5016 | -0.0039 | -0.0064 to -0.0016 |
| mvrv | 7 | 5982 | 804 | -0.0947 | -0.1636 to -0.0242 | -0.1845 / -0.1036 / -0.068 / 0.0659 | 0.4656 | 0.4248 to 0.5052 | 0.5027 | -0.0267 | -0.0429 to -0.0116 |
| mvrv | 14 | 5975 | 498 | -0.0929 | -0.1808 to -0.0051 | -0.2048 / -0.1247 / -0.0546 / 0.1124 | 0.4799 | 0.4278 to 0.5302 | 0.5031 | -0.0509 | -0.0805 to -0.0217 |
| mvrv | 28 | 5961 | 311 | -0.116 | -0.2277 to -0.0073 | -0.2694 / -0.1525 / -0.0624 / 0.1957 | 0.4806 | 0.4127 to 0.5466 | 0.5031 | -0.0905 | -0.1498 to -0.0349 |
| mayer | 1 | 3616 | 3025 | -0.039 | -0.0772 to -0.0054 | 0.0532 / -0.0578 / -0.0349 / -0.012 | 0.4822 | 0.4592 to 0.5057 | 0.5074 | -0.0013 | -0.0035 to 0.0005 |
| mayer | 7 | 3610 | 610 | -0.0699 | -0.1562 to 0.0066 | 0.3941 / -0.0801 / -0.1062 / -0.0215 | 0.4772 | 0.4287 to 0.5234 | 0.508 | -0.0129 | -0.0259 to -0.0011 |
| mayer | 14 | 3603 | 386 | -0.0918 | -0.1947 to 0.0081 | 0.7157 / -0.1055 / -0.1322 / -0.033 | 0.478 | 0.4171 to 0.536 | 0.5121 | -0.0261 | -0.0498 to -0.0047 |
| mayer | 28 | 3589 | 226 | -0.1207 | -0.2513 to 0.0162 | 0.5344 / -0.1125 / -0.2161 / -0.0155 | 0.4717 | 0.3868 to 0.5609 | 0.5142 | -0.0424 | -0.0903 to 0.0013 |
| puell | 1 | 5639 | 3925 | -0.0393 | -0.0711 to -0.0091 | -0.0581 / -0.0595 / -0.0162 / -0.0163 | 0.4914 | 0.472 to 0.5099 | 0.5128 | -0.0013 | -0.0033 to 0.0007 |
| puell | 7 | 5633 | 840 | -0.0315 | -0.098 to 0.0342 | -0.0488 / -0.0743 / 0.007 / 0.0121 | 0.5184 | 0.4774 to 0.5577 | 0.5192 | -0.0053 | -0.019 to 0.0068 |
| puell | 14 | 5626 | 578 | -0.0095 | -0.0901 to 0.0687 | -0.0001 / -0.0856 / 0.0258 / 0.0534 | 0.5445 | 0.4886 to 0.5958 | 0.5237 | -0.0075 | -0.0327 to 0.0143 |
| puell | 28 | 5612 | 342 | -0.0078 | -0.1156 to 0.0936 | 0.0198 / -0.1043 / 0.0029 / 0.1029 | 0.5526 | 0.4806 to 0.6199 | 0.526 | -0.0106 | -0.0597 to 0.0341 |
| regime | 1 | 3609 | 3239 | 0.046 | 0.0118 to 0.0814 | 0.1042 / 0.0296 / 0.0354 / -0.018 | 0.5413 | 0.5212 to 0.5635 | 0.5229 | 0.0016 | -0.0001 to 0.0036 |
| regime | 7 | 3603 | 557 | 0.0674 | -0.0123 to 0.151 | 0.1716 / 0.0325 / 0.0691 / -0.0756 | 0.532 | 0.487 to 0.5831 | 0.5251 | 0.0122 | 0.0019 to 0.0247 |
| regime | 14 | 3596 | 344 | 0.0705 | -0.035 to 0.1746 | 0.2238 / -0.0075 / 0.0705 / -0.1024 | 0.5309 | 0.4658 to 0.5966 | 0.5387 | 0.0229 | 0.002 to 0.0446 |
| regime | 28 | 3582 | 188 | 0.0703 | -0.078 to 0.2052 | 0.2752 / -0.0122 / 0.0958 / -0.2025 | 0.5152 | 0.4327 to 0.6042 | 0.5458 | 0.0417 | -0.0005 to 0.0914 |
| netliq | 1 | 133 | 133 | 0.0358 | -0.147 to 0.1517 | 0.063 / – / -0.1257 / – | 0.5714 | 0.4286 to 0.7143 | 0.4831 | 0.0006 | -0.0088 to 0.0106 |
| netliq | 7 | 133 | 35 | 0.0218 | -0.3673 to 0.2882 | -0.1372 / – / -0.0794 / – | 0.4643 | 0.1429 to 0.75 | 0.5019 | -0.0013 | -0.0534 to 0.0418 |
| netliq | 14 | 133 | 30 | 0.0542 | -0.4048 to 0.2843 | -0.0334 / – / 0.0662 / – | 0.6429 | 0.3571 to 1 | 0.5056 | 0.0105 | -0.0479 to 0.0718 |
| netliq | 28 | 133 | 18 | -0.0901 | -0.7061 to 0.1611 | 0.7006 / – / -0.1852 / – | 0.25 | – | 0.5056 | 0.0277 | – |
| stablecoins | 1 | 3282 | 3282 | 0.0334 | 0.002 to 0.0671 | 0.0033 / 0.0814 / 0.0229 / 0.0261 | 0.5285 | 0.5098 to 0.5467 | 0.5079 | 0.0013 | 0 to 0.0028 |
| stablecoins | 7 | 3276 | 640 | 0.0704 | -0.0073 to 0.1517 | 0.0683 / 0.2302 / 0.0367 / 0.025 | 0.5268 | 0.4864 to 0.5689 | 0.5063 | 0.0088 | 0.0002 to 0.0184 |
| stablecoins | 14 | 3269 | 403 | 0.097 | 0.0001 to 0.1918 | 0.1348 / 0.3011 / 0.0458 / 0.037 | 0.5356 | 0.4848 to 0.5898 | 0.5104 | 0.0168 | 0.002 to 0.0338 |
| stablecoins | 28 | 3255 | 205 | 0.1157 | -0.0372 to 0.246 | 0.127 / 0.4239 / 0.0644 / 0.006 | 0.5376 | 0.4667 to 0.6097 | 0.5152 | 0.0295 | -0.0019 to 0.0614 |
| dgs2 | 1 | 6004 | 6004 | 0.0196 | -0.0021 to 0.0429 | 0.0284 / -0.0021 / 0.0385 / 0.0137 | 0.5127 | 0.4804 to 0.5415 | 0.4952 | 0.0014 | -0.0011 to 0.0031 |
| dgs2 | 7 | 5998 | 1662 | 0.029 | -0.0196 to 0.0779 | 0.1054 / -0.0317 / 0.1155 / -0.0399 | 0.5288 | 0.4654 to 0.5899 | 0.4918 | 0.0041 | -0.0118 to 0.0163 |
| dgs2 | 14 | 5991 | 1152 | 0.0205 | -0.0383 to 0.0784 | 0.0731 / -0.0617 / 0.1262 / -0.0594 | 0.5219 | 0.4447 to 0.5956 | 0.4901 | 0.0018 | -0.0223 to 0.0227 |
| dgs2 | 28 | 5977 | 790 | 0.0086 | -0.0629 to 0.0782 | 0.1117 / -0.1087 / 0.1493 / -0.118 | 0.4936 | 0.3949 to 0.5877 | 0.4895 | 0.0051 | -0.0361 to 0.0391 |
| dfii10 | 1 | 6004 | 6004 | 0.0052 | -0.0184 to 0.0301 | 0.0065 / -0.0125 / 0.0164 / -0.0048 | 0.4978 | 0.4684 to 0.5253 | 0.4947 | 0.0009 | -0.0015 to 0.0032 |
| dfii10 | 7 | 5998 | 1229 | 0.034 | -0.0206 to 0.0909 | 0.068 / -0.0177 / 0.0976 / -0.0547 | 0.5244 | 0.4702 to 0.5822 | 0.491 | 0.0066 | -0.0089 to 0.0227 |
| dfii10 | 14 | 5991 | 757 | 0.0293 | -0.0422 to 0.0978 | 0.0816 / -0.0179 / 0.1275 / -0.1215 | 0.52 | 0.4524 to 0.5964 | 0.4891 | 0.0122 | -0.0153 to 0.042 |
| dfii10 | 28 | 5977 | 490 | 0.0119 | -0.0726 to 0.1027 | 0.0884 / -0.0109 / 0.1308 / -0.2279 | 0.4655 | 0.3814 to 0.556 | 0.4884 | 0.0215 | -0.0352 to 0.0802 |
| dxy | 1 | 6004 | 5747 | 0.0149 | -0.0104 to 0.0411 | -0.0231 / 0.0392 / 0.0255 / 0.0207 | 0.5123 | 0.4865 to 0.5374 | 0.4955 | 0.0009 | -0.0016 to 0.0036 |
| dxy | 7 | 5998 | 1168 | 0.04 | -0.0153 to 0.0985 | -0.0225 / 0.1029 / 0.0661 / 0.0117 | 0.5187 | 0.4702 to 0.5655 | 0.4924 | 0.007 | -0.0088 to 0.0242 |
| dxy | 14 | 5991 | 709 | 0.0389 | -0.0343 to 0.1119 | -0.0074 / 0.1234 / 0.0378 / 0.0119 | 0.5019 | 0.4377 to 0.5611 | 0.4911 | 0.0184 | -0.0123 to 0.0504 |
| dxy | 28 | 5977 | 478 | 0.0543 | -0.0343 to 0.1421 | 0.0284 / 0.1613 / 0.0625 / -0.0154 | 0.5252 | 0.4475 to 0.5966 | 0.4906 | 0.0356 | -0.0241 to 0.0953 |
| hy_oas | 1 | 1067 | 1067 | -0.0025 | -0.0511 to 0.0461 | 0.0332 / -0.0313 / – / 0.0245 | 0.5 | 0.4255 to 0.5638 | 0.4983 | -0.0001 | -0.0044 to 0.0023 |
| hy_oas | 7 | 1061 | 263 | 0.0193 | -0.1047 to 0.1338 | 0.0073 / -0.086 / – / 0.2098 | 0.5745 | 0.3404 to 0.7872 | 0.5002 | 0.0077 | -0.0214 to 0.0365 |
| hy_oas | 14 | 1054 | 140 | 0.0012 | -0.1652 to 0.1586 | 0.0388 / -0.1612 / – / 0.2357 | 0.5495 | 0.2857 to 0.7912 | 0.4985 | 0.0013 | -0.0525 to 0.0382 |
| hy_oas | 28 | 1040 | 79 | -0.0159 | -0.2406 to 0.1947 | 0.0427 / -0.217 / – / 0.2759 | 0.5 | 0.125 to 0.6932 | 0.4902 | -0.003 | -0.1375 to 0.0535 |
| vix | 1 | 6004 | 5036 | 0.0289 | 0.0011 to 0.0566 | 0.0891 / 0.0117 / -0.0105 / 0.0064 | 0.5254 | 0.5061 to 0.5458 | 0.5097 | 0.0026 | 0.0008 to 0.0044 |
| vix | 7 | 5998 | 1015 | 0.0612 | -0.0035 to 0.122 | 0.1997 / 0.0275 / -0.0445 / 0.0464 | 0.5451 | 0.5047 to 0.582 | 0.5165 | 0.0206 | 0.0088 to 0.0328 |
| vix | 14 | 5991 | 668 | 0.0677 | -0.0102 to 0.1404 | 0.2294 / -0.0056 / -0.0456 / 0.0633 | 0.5546 | 0.502 to 0.6026 | 0.52 | 0.0361 | 0.0155 to 0.0583 |
| vix | 28 | 5977 | 424 | 0.0537 | -0.0461 to 0.1457 | 0.1909 / -0.0127 / -0.0112 / -0.0015 | 0.5347 | 0.4721 to 0.5928 | 0.522 | 0.0537 | 0.0145 to 0.0948 |
| equity_trend | 1 | 6004 | 5495 | 0.0319 | 0.0054 to 0.0573 | 0.0507 / 0.0179 / 0.0618 / -0.03 | 0.5298 | 0.5165 to 0.5435 | 0.5186 | 0.0029 | 0.0015 to 0.0042 |
| equity_trend | 7 | 5998 | 1009 | 0.0429 | -0.0206 to 0.1038 | 0.0706 / 0.0213 / 0.097 / -0.072 | 0.5386 | 0.5095 to 0.5666 | 0.5317 | 0.0181 | 0.0095 to 0.0272 |
| equity_trend | 14 | 5991 | 602 | 0.0431 | -0.0409 to 0.1208 | 0.1051 / -0.0151 / 0.12 / -0.1175 | 0.5423 | 0.503 to 0.5803 | 0.5385 | 0.0345 | 0.0177 to 0.0516 |
| equity_trend | 28 | 5977 | 343 | 0.0475 | -0.0649 to 0.1491 | 0.1533 / -0.1026 / 0.1876 / -0.1704 | 0.5417 | 0.4934 to 0.5918 | 0.5423 | 0.0659 | 0.0309 to 0.1017 |
| funding | 1 | 5 | 5 | -0.3536 | -1 to -0.1336 | – / – / – / – | 0 | – | 0.4 | -0.0461 | – |
| funding | 7 | 0 | – | – | – |  | – | – | – | – | – |
| funding | 14 | 0 | – | – | – |  | – | – | – | – | – |
| funding | 28 | 0 | – | – | – |  | – | – | – | – | – |
| oi_price | 1 | 94 | 94 | 0.2549 | 0.0884 to 0.4361 | 0.0218 / -0.1163 / 0.3731 / 0.4449 | 0.5833 | 0.4167 to 0.8333 | 0.4468 | 0.0175 | 0.0036 to 0.034 |
| oi_price | 7 | 88 | 67 | 0.1197 | -0.1203 to 0.354 | 0.0748 / -0.258 / 0.1672 / 0.4087 | 0.3636 | – | 0.2045 | -0.0102 | – |
| oi_price | 14 | 81 | 50 | 0.1156 | -0.1556 to 0.3616 | -0.0536 / 0.0597 / -0.0434 / 0.5221 | 0.2 | – | 0.0864 | -0.0715 | – |
| oi_price | 28 | 67 | 67 | -0.0833 | -0.314 to 0.0126 | 0.0373 / -0.4082 / -0.3572 / 0.0174 | 0 | – | 0 | -0.2588 | – |
| basis | 1 | 0 | – | – | – |  | – | – | – | – | – |
| basis | 7 | 0 | – | – | – |  | – | – | – | – | – |
| basis | 14 | 0 | – | – | – |  | – | – | – | – | – |
| basis | 28 | 0 | – | – | – |  | – | – | – | – | – |
| fng | 1 | 3247 | 2837 | -0.0313 | -0.0679 to 0.0048 | -0.0054 / -0.0554 / -0.0052 / -0.0284 | 0.4767 | 0.4451 to 0.5032 | 0.5025 | -0.0027 | -0.0055 to -0.0003 |
| fng | 7 | 3241 | 692 | -0.0358 | -0.1105 to 0.0381 | 0.1078 / -0.1342 / 0.04 / -0.0586 | 0.479 | 0.413 to 0.5388 | 0.5025 | -0.0104 | -0.0273 to 0.0025 |
| fng | 14 | 3234 | 419 | -0.0157 | -0.1131 to 0.0803 | 0.1423 / -0.126 / 0.0804 / -0.0339 | 0.5244 | 0.4487 to 0.591 | 0.5036 | -0.0152 | -0.045 to 0.0076 |
| fng | 28 | 3220 | 241 | -0.0196 | -0.1361 to 0.1154 | 0.2016 / -0.2178 / 0.1079 / 0.0209 | 0.5379 | 0.4295 to 0.641 | 0.5043 | -0.0212 | -0.0794 to 0.0273 |

## Layers (all signals, before any gate)

| Name | Days ahead | n | Eff. n | IC | IC 95% | Sub-period IC | Hit | Hit 95% | Base | Signed return | Return 95% |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | 1 | 3609 | 3609 | 0.0359 | 0.0042 to 0.069 | 0.0619 / 0.0401 / 0.0493 / -0.024 | 0.5273 | 0.5103 to 0.5437 | 0.5225 | 0.0009 | -0.0003 to 0.0023 |
| A | 7 | 3603 | 652 | 0.0641 | -0.0108 to 0.1434 | 0.1249 / 0.0914 / 0.1051 / -0.0801 | 0.5267 | 0.4897 to 0.5637 | 0.5248 | 0.0075 | -0.0009 to 0.0165 |
| A | 14 | 3596 | 388 | 0.079 | -0.0243 to 0.1753 | 0.1956 / 0.0725 / 0.1214 / -0.0893 | 0.5336 | 0.4848 to 0.5828 | 0.5381 | 0.0143 | -0.0013 to 0.0309 |
| A | 28 | 3582 | 232 | 0.071 | -0.0645 to 0.1911 | 0.2975 / 0.0497 / 0.0908 / -0.1543 | 0.5315 | 0.4672 to 0.5978 | 0.5451 | 0.0274 | -0.0038 to 0.0606 |
| B | 1 | 6004 | 5284 | 0.0463 | 0.0191 to 0.0739 | 0.0745 / 0.0413 / 0.0414 / 0.0143 | 0.5313 | 0.5181 to 0.5438 | 0.5159 | 0.0028 | 0.0013 to 0.0041 |
| B | 7 | 5998 | 1037 | 0.0936 | 0.0312 to 0.1532 | 0.19 / 0.0834 / 0.1079 / -0.0187 | 0.5389 | 0.5097 to 0.5665 | 0.5272 | 0.0174 | 0.0082 to 0.0263 |
| B | 14 | 5991 | 653 | 0.1088 | 0.0277 to 0.1829 | 0.2268 / 0.0714 / 0.147 / -0.0262 | 0.5461 | 0.5071 to 0.5831 | 0.533 | 0.0335 | 0.0159 to 0.0502 |
| B | 28 | 5977 | 389 | 0.1058 | 0.0021 to 0.1998 | 0.2312 / 0.0534 / 0.1777 / -0.0998 | 0.5349 | 0.4868 to 0.579 | 0.5364 | 0.0598 | 0.0258 to 0.0944 |
| C | 1 | 94 | 94 | 0.0702 | -0.0942 to 0.2579 | 0.0308 / -0.1163 / 0.4876 / 0.289 | 0.4222 | 0.3333 to 0.5333 | 0.4468 | -0.0068 | -0.0203 to 0.003 |
| C | 7 | 88 | 38 | -0.022 | -0.3806 to 0.2617 | 0.0679 / -0.258 / 0.5867 / 0.4087 | 0.25 | 0.05 to 0.375 | 0.2045 | -0.0529 | -0.1281 to -0.0156 |
| C | 14 | 81 | 22 | -0.1547 | -0.6526 to 0.2046 | -0.0433 / 0.0597 / 0.0914 / 0.5221 | 0.1818 | 0 to 0.303 | 0.0864 | -0.1301 | -0.2319 to -0.1085 |
| C | 28 | 67 | 67 | -0.2233 | -0.3827 to 0.1322 | 0.0219 / -0.4082 / -0.3572 / 0.1818 | 0 | – | 0 | -0.2685 | – |

## Composite (monthly gate for "gated")

| Name | Days ahead | n | Eff. n | IC | IC 95% | Sub-period IC | Hit | Hit 95% | Base | Signed return | Return 95% |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all signals | 1 | 3609 | 3598 | 0.0577 | 0.0253 to 0.0914 | 0.0945 / 0.0209 / 0.0472 / 0.0154 | 0.5269 | 0.5117 to 0.5418 | 0.5196 | 0.0014 | 0.0002 to 0.0027 |
| all signals | 7 | 3603 | 620 | 0.0962 | 0.0212 to 0.1777 | 0.1818 / 0.0539 / 0.0868 / -0.0426 | 0.5264 | 0.4925 to 0.5594 | 0.5215 | 0.0076 | 0.0001 to 0.0156 |
| all signals | 14 | 3596 | 360 | 0.119 | 0.0099 to 0.2239 | 0.2653 / 0.0254 / 0.081 / -0.0548 | 0.5359 | 0.4895 to 0.5795 | 0.5331 | 0.0159 | 0.0022 to 0.0308 |
| all signals | 28 | 3582 | 206 | 0.1258 | -0.0282 to 0.2528 | 0.3735 / -0.0265 / 0.0908 / -0.1387 | 0.5393 | 0.4814 to 0.5972 | 0.5392 | 0.031 | 0.0031 to 0.0614 |
| gated | 1 | 0 | – | – | – |  | – | – | – | – | – |
| gated | 7 | 0 | – | – | – |  | – | – | – | – | – |
| gated | 14 | 0 | – | – | – |  | – | – | – | – | – |
| gated | 28 | 0 | – | – | – |  | – | – | – | – | – |

## Daily verdict (1-day)

Voting: regime, stablecoins, vix, equity_trend. Composite gate: history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0. Badge: Unvalidated. Forward log: 0 days, 0 matured, IC –, interval –.

| Run | Costs | Days | Annual | Annual 95% | Sharpe | Max drawdown | Exposure | Trades |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| strategy | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| strategy | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| buyAndHold | none | 6006 | 1.2469 | 0.4313 to 2.8166 | 0.9147 | 0.9275 | 1 | 1 |
| buyAndHold | 10 bp per side | 6006 | 1.2467 | 0.4313 to 2.8166 | 0.9146 | 0.9275 | 1 | 1 |
| sma200 | none | 6006 | 1.0177 | 0.3451 to 2.1839 | 1.0019 | 0.8384 | 0.6026 | 106 |
| sma200 | 10 bp per side | 6006 | 1.0047 | 0.3342 to 2.1707 | 0.9926 | 0.841 | 0.6026 | 106 |

Random signals (1000): p-value 1.

## Weekly verdict (7-day)

Voting: none. Composite gate: history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0. Badge: Unvalidated. Forward log: 0 days, 0 matured, IC –, interval –.

| Run | Costs | Days | Annual | Annual 95% | Sharpe | Max drawdown | Exposure | Trades |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| strategy | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| strategy | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| buyAndHold | none | 6006 | 1.2469 | 0.4313 to 2.8166 | 0.9147 | 0.9275 | 1 | 1 |
| buyAndHold | 10 bp per side | 6006 | 1.2467 | 0.4313 to 2.8166 | 0.9146 | 0.9275 | 1 | 1 |
| sma200 | none | 6006 | 1.0177 | 0.3451 to 2.1839 | 1.0019 | 0.8384 | 0.6026 | 106 |
| sma200 | 10 bp per side | 6006 | 1.0047 | 0.3342 to 2.1707 | 0.9926 | 0.841 | 0.6026 | 106 |

Random signals (1000): p-value 1.

## 14-day verdict (14-day)

Voting: stablecoins. Composite gate: history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0. Badge: Unvalidated. Forward log: 0 days, 0 matured, IC –, interval –.

| Run | Costs | Days | Annual | Annual 95% | Sharpe | Max drawdown | Exposure | Trades |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| strategy | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| strategy | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| buyAndHold | none | 6006 | 1.2469 | 0.4313 to 2.8166 | 0.9147 | 0.9275 | 1 | 1 |
| buyAndHold | 10 bp per side | 6006 | 1.2467 | 0.4313 to 2.8166 | 0.9146 | 0.9275 | 1 | 1 |
| sma200 | none | 6006 | 1.0177 | 0.3451 to 2.1839 | 1.0019 | 0.8384 | 0.6026 | 106 |
| sma200 | 10 bp per side | 6006 | 1.0047 | 0.3342 to 2.1707 | 0.9926 | 0.841 | 0.6026 | 106 |

Random signals (1000): p-value 1.

## Monthly verdict (28-day)

Voting: none. Composite gate: history 0 days, needs 730; IC positive in 0 of 4 sub-periods; 95% interval not entirely above 0. Badge: Unvalidated. Forward log: 2 days, 0 matured, IC –, interval –.

| Run | Costs | Days | Annual | Annual 95% | Sharpe | Max drawdown | Exposure | Trades |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| strategy | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| strategy | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | none | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| shortSensitivity | 10 bp per side | 6006 | 0 | 0 to 0 | – | 0 | 0 | 0 |
| buyAndHold | none | 6006 | 1.2469 | 0.4313 to 2.8166 | 0.9147 | 0.9275 | 1 | 1 |
| buyAndHold | 10 bp per side | 6006 | 1.2467 | 0.4313 to 2.8166 | 0.9146 | 0.9275 | 1 | 1 |
| sma200 | none | 6006 | 1.0177 | 0.3451 to 2.1839 | 1.0019 | 0.8384 | 0.6026 | 106 |
| sma200 | 10 bp per side | 6006 | 1.0047 | 0.3342 to 2.1707 | 0.9926 | 0.841 | 0.6026 | 106 |

Random signals (1000): p-value 1.

## Strategy, all signals (reference)

| Run | Costs | Days | Annual | Annual 95% | Sharpe | Max drawdown | Exposure | Trades |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| strategy | none | 3645 | 0.4325 | 0.004 to 1.1766 | 0.6582 | 0.6942 | 0.6099 | 56 |
| strategy | 10 bp per side | 3645 | 0.4244 | -0.0022 to 1.1658 | 0.6478 | 0.6961 | 0.6099 | 56 |
| shortSensitivity | none | 3645 | 0.4325 | 0.004 to 1.1766 | 0.6582 | 0.6942 | 0.6099 | 56 |
| shortSensitivity | 10 bp per side | 3645 | 0.4244 | -0.0022 to 1.1658 | 0.6478 | 0.6961 | 0.6099 | 56 |
| buyAndHold | none | 3645 | 0.4588 | -0.055 to 1.4506 | 0.5564 | 0.8378 | 1 | 1 |
| buyAndHold | 10 bp per side | 3645 | 0.4586 | -0.055 to 1.4506 | 0.5562 | 0.8378 | 1 | 1 |
| sma200 | none | 3645 | 0.479 | 0.0419 to 1.2431 | 0.7478 | 0.6513 | 0.5775 | 68 |
| sma200 | 10 bp per side | 3645 | 0.4689 | 0.0341 to 1.2307 | 0.7346 | 0.6513 | 0.5775 | 68 |

Random signals (1000): p-value 0.2058.

## Full-signal period

0 days, – to –. Never readable and left out: basis.

Too few days.

## Open interest unread dates

2010-07-18 to 2026-09-21

## Notes

- basis: no free history of expired quarterlies; unread on every date
- Binance Futures and Bybit are not requested (often blocked on GitHub runners)
