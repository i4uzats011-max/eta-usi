Place container-wise actual cost sheet Excel files (.xlsx / .xlsm / .xls) in this `cost sheets` folder.
File naming example:
  - USSI-244.xlsx
  - MSKU1234567_Cost_Sheet.xlsx
  - MM-12_Actuals.xls

The 24/7 Local ML Daemon monitors this folder automatically time-to-time and trains the
anti-overfit Container Actual Cost ML model (StandardScaler + RidgeCV L2 + IQR Winsorize + K-Fold CV).
