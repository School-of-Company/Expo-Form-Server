# 성능 지표 결과 JSON(report/metric-schema.md, schemaVersion 1) 검사식. `jq -e -f` 로 쓴다.
# perf-report.cjs 의 validateResult 와 같은 규칙이다. 한쪽을 바꾸면 다른 쪽도 바꾼다.
def nonneg: type == "number" and . >= 0 and . <= 1e12;
def str($n): type == "string" and length <= $n;
def scalar: type == "string" or type == "number" or type == "boolean";

type == "object"
and .schemaVersion == 1
and (.metricSet | type == "string" and test("\\A[a-z0-9-]{1,64}\\z"))
and (.title | str(300))
and (.stable | type == "boolean")
and (.params | type == "object" and length <= 50 and all(.[]; scalar and (tostring | length) <= 200))
and (.env | type == "object" and length <= 50 and all(.[]; str(200)))
and (.details | type == "object" and length <= 20 and all(.[]; type == "array" and length <= 500 and all(.[]; str(2000))))
and (.metrics | type == "array" and length >= 1 and length <= 100 and all(.[];
      type == "object"
      and (.id | type == "string" and test("\\A[A-Za-z0-9._-]{1,100}\\z"))
      and (.label | str(200))
      and (.unit | type == "string" and test("\\A[A-Za-z0-9%/_-]{1,20}\\z"))
      and (.value | nonneg)
      and (.kind == "max" or .kind == "invariant")
      and (if .kind == "invariant"
           then (.samples | type == "array" and length >= 2 and length <= 20
                 and all(.[]; type == "object" and (.label | str(100)) and (.value | nonneg)))
           else true end)))
and ([.metrics[].id] | length == (unique | length))
