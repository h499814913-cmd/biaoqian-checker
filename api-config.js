/* 标前自查官 · AI 抽取接口地址配置
 * 留空 '' = 同源 /api/extract（EdgeOne 部署，行为不变）。
 * 长期公网方案（GitHub Pages + 腾讯云 SCF 函数 URL）：把下面改成你的 SCF 函数 URL，例如
 *   window.BIAOQIAN_API_URL = 'https://service-xxxxxx.gz.apigw.tencentcs.com/release/extract';
 * 该值仅为接口地址，不含任何密钥；AI 网关密钥只配置在 SCF 环境变量中。
 */
window.BIAOQIAN_API_URL = 'https://1561175774-5yppjuwp8d.ap-guangzhou.tencentscf.com';