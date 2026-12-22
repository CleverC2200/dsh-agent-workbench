const salesCategory = `CASE WHEN COUNT(DISTINCT CASE WHEN TRIM(product_categ)<>'' THEN TRIM(product_categ) END)=1
    AND COUNT(DISTINCT CASE WHEN TRIM(product_categ_name)<>'' THEN TRIM(product_categ_name) END)=1
    THEN MAX(CASE WHEN TRIM(product_categ)<>'' AND TRIM(product_categ_name)<>'' THEN TRIM(product_categ_name) END) END`;

export const salesProductsSql = `SELECT material_code AS sku,
  ${salesCategory} AS category,
  ${salesCategory} AS item
  FROM agents_dim_material_prod_sales_info_d
  WHERE NULLIF(TRIM(material_code),'') IS NOT NULL GROUP BY material_code`;
