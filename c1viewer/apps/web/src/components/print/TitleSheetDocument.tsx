import { useMemo } from "react";
import { encodeCode128B, type TitleSheetOperationRow, type TitleSheetResponse } from "@1c-to-1r/shared";
import { BokhuaPrintHeader } from "./BokhuaLetterhead.tsx";
import { formatSpacedCardNumber } from "./printMappers.ts";

const FORM_108_DECREE = [
  "საქართველოს შრომის, ჯანმრთელობისა და",
  "სოციალური დაცვის მინისტრის 2009 წლის 19",
  "მარტის N 108/ნ ბრძანების შესაბამისად",
] as const;

const MIN_OPERATION_ROWS = 4;

function CheckItem({ checked, label }: { checked: boolean; label: string }) {
  return (
    <span className="ts-check-item">
      <span className="ts-checkbox" aria-hidden="true">{checked ? "☑" : "☐"}</span>
      {label}
    </span>
  );
}

function DiagBox({ label, value, tall, compact, className }: {
  label: string;
  value?: string;
  tall?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const cls = [
    "ts-box",
    tall ? "ts-box-tall" : "",
    compact ? "ts-box-compact" : "",
    className ?? "",
  ].filter(Boolean).join(" ");
  return (
    <div className={cls}>
      <div className="ts-box-label">{label}</div>
      <div className="ts-box-value">{value || ""}</div>
    </div>
  );
}

export function TitleSheetDocument({ data }: { data: TitleSheetResponse }) {
  const barcode = useMemo(
    () => (data.cardNumber ? encodeCode128B(data.cardNumber) : null),
    [data.cardNumber]
  );
  const spacedCard = useMemo(() => formatSpacedCardNumber(data.cardNumber), [data.cardNumber]);
  const opsRows: TitleSheetOperationRow[] = useMemo(() => {
    const padded = [...data.operations];
    while (padded.length < MIN_OPERATION_ROWS) {
      padded.push({ name: "", dateRange: "", anesthesia: "", complications: "" });
    }
    return padded;
  }, [data.operations]);

  return (
    <div className="ts-document">
      {/* Page 1: Official Form N 108/ნ Front */}
      <article className="a4-sheet a4-page-frame ts-form">
        <BokhuaPrintHeader
          barcode={barcode}
          barcodeLabel={spacedCard || undefined}
          rightDecreeLines={FORM_108_DECREE}
        />

        <h1 className="ts-title">
          სტაციონარული პაციენტის სამედიცინო ბარათი № {data.cardNumber || "________"}
        </h1>

        <div className="ts-top-clinical">
          <div className="ts-top-line">
            <span className="ts-label">სისხლის ჯგუფი და Rh-ფაქტორი:</span>
            <span className="ts-underline-val">{data.bloodGroupRh}</span>
          </div>
          <div className="ts-top-line">
            <span className="ts-label">ალერგია:</span>
            <span className="ts-underline-val">{data.allergies}</span>
          </div>
          <div className="ts-subhint">(პრეპარატის დასახელება)</div>
          <div className="ts-top-line">
            <span className="ts-label">საშიში ინფექციები:</span>
            <span className="ts-underline-val">{data.dangerousInfections}</span>
          </div>
        </div>

        <section className="ts-demo-section" aria-label="პაციენტის დემოგრაფიული მონაცემები">
          <div className="ts-row">
            <span className="ts-label">პაციენტის სახელი, გვარი:</span>
            <strong className="ts-patient-name">{data.fullName || "—"}</strong>
          </div>

          <div className="ts-grid-3">
            <div className="ts-field">
              <span className="ts-label">სქესი:</span>
              <span>{data.sex || "—"}</span>
            </div>
            <div className="ts-field">
              <span className="ts-label">დაბადების თარიღი:</span>
              <span>{data.birthDateFormatted || "—"}</span>
            </div>
            <div className="ts-field">
              <span className="ts-label">ასაკი:</span>
              <span>{data.ageYears != null ? `${data.ageYears} წ.` : "—"}</span>
            </div>
          </div>

          <div className="ts-grid-2">
            <div className="ts-field">
              <span className="ts-label">ოჯახური მდგომარეობა:</span>
              <CheckItem checked={data.maritalStatus === "single"} label="დასაოჯახებელი" />
              <CheckItem checked={data.maritalStatus === "married"} label="დაოჯახებული" />
            </div>
            <div className="ts-field">
              <span className="ts-label">პირადი ნომერი:</span>
              <span>{data.personalId || "—"}</span>
            </div>
          </div>

          <div className="ts-grid-2">
            <div className="ts-field">
              <span className="ts-label">მისამართი:</span>
              <span>{data.address || "—"}</span>
            </div>
            <div className="ts-field">
              <span className="ts-label">ტელეფონი:</span>
              <span>{data.phone || "—"}</span>
            </div>
          </div>

          <div className="ts-row">
            <span className="ts-label">სამუშაო ადგილი, პროფესია, თანამდებობა:</span>
            <span>{data.occupation || "—"}</span>
          </div>

          <div className="ts-grid-2">
            <div className="ts-field">
              <span className="ts-label">სადაზღვევო კომპანია:</span>
              <span>{data.insuranceCompany || "—"}</span>
            </div>
            <div className="ts-field">
              <span className="ts-label">პოლისის ნომერი:</span>
              <span>{data.policyNumber || "—"}</span>
            </div>
          </div>

          <div className="ts-row">
            <span className="ts-label">ჰოსპიტალიზაციის თარიღი და დრო:</span>
            <span>{data.admissionDateTime || "—"}</span>
          </div>

          <div className="ts-grid-2">
            <div className="ts-field">
              <span className="ts-label">განყოფილება:</span>
              <span>{data.departmentName || "—"}</span>
            </div>
            <div className="ts-field">
              <span className="ts-label">პალატის ნომერი:</span>
              <span>{data.roomName || "—"}</span>
            </div>
          </div>

          <div className="ts-row">
            <span className="ts-label">სხვა განყოფილებაში გადაყვანა:</span>
            <span>{data.transfersText || "—"}</span>
          </div>

          <div className="ts-row">
            <span className="ts-label">ტრანსპორტირების სახეობა:</span>
            <span>{data.transportType || "—"}</span>
          </div>

          <div className="ts-grid-2">
            <div className="ts-field">
              <span className="ts-label">მოყვანილია (ვის მიერ):</span>
              <span>{data.broughtBy || "—"}</span>
            </div>
            <div className="ts-field">
              <span className="ts-label">ვინ გამოგზავნა პაციენტი:</span>
              <span>{data.referredBy || "—"}</span>
            </div>
          </div>

          <div className="ts-row">
            <span className="ts-label">სტაციონარში მოყვანილია სასწრაფო ჩვენების გამო:</span>
            <CheckItem checked={data.urgentAdmission === true} label="დიახ" />
            <CheckItem checked={data.urgentAdmission === false} label="არა" />
          </div>

          <div className="ts-row">
            <span>
              <strong>{data.hoursSinceOnset || "__________"}</strong> საათის შემდეგ დაავადების დაწყებიდან,{" "}
              <strong>{data.hoursSinceTrauma || "__________"}</strong> ტრამვის შემთხვევაში:
            </span>
          </div>

          <div className="ts-row">
            <span className="ts-label">ჰოსპიტალიზებულია გეგმიურად:</span>
            <CheckItem checked={data.plannedAdmission === true} label="დიახ" />
            <CheckItem checked={data.plannedAdmission === false} label="არა" />
          </div>
        </section>

        <DiagBox label="გამომგზავნი დაწესებულების დიაგნოზი:" value={data.referralDiagnosis} />
        <DiagBox label="დიაგნოზი შემოსვლისას (წინასწარი):" value={data.admissionDiagnosis} />

        <div className="ts-clinical-row">
          <DiagBox
            label="კლინიკური დიაგნოზი"
            value={data.clinicalDiagnosis}
            tall
            className="ts-clinical-main"
          />
          <DiagBox
            label="დადგენის თარიღი"
            value={data.clinicalDiagnosisDate}
            tall
            className="ts-clinical-date"
          />
        </div>

        <div className="ts-final-heading">დასკვნითი კლინიკური დიაგნოზი (გამოწერისას):</div>
      </article>

      {/* Page 2: Official Form N 108/ნ Back */}
      <article className="a4-sheet a4-page-frame ts-form a4-page-break">
        <DiagBox label="ძირითადი დაავადება" value={data.finalPrimaryDiagnosis} tall />
        <DiagBox label="ძირითადი დაავადების გართულება (გართულებები)" value={data.finalComplications} />
        <DiagBox label="თანმხლები დაავადება (დაავადებები)" value={data.finalConcomitant} />
        <DiagBox
          label="ჰოსპიტალიზირებულია მიმდინარე წელს ამ დაავადების გამო:"
          value={data.hospitalizedThisYear}
          compact
        />

        <div className="ts-ops-heading">
          ოპერაციული მკურნალობა, გაუტკივარების მეთოდები და შემდგომი გართულებები:
        </div>
        <table className="ts-ops-table">
          <thead>
            <tr>
              <th>ოპერაციის დასახელება</th>
              <th>თარიღი, საათი</th>
              <th>გაუტკივარების მეთოდი</th>
              <th>გართულებები</th>
            </tr>
          </thead>
          <tbody>
            {opsRows.map((op, idx) => (
              <tr key={idx}>
                <td>{op.name}</td>
                <td>{op.dateRange}</td>
                <td>{op.anesthesia}</td>
                <td>{op.complications}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="ts-sick-leave">
          <span className="ts-label">გაცემული საავადმყოფო ფურცლის №</span>
          <span className="ts-underline-val">{data.sickLeaveNumber}</span>
          <span className="ts-label">თარიღი</span>
          <span className="ts-underline-val">{data.sickLeaveFrom}</span>
          <span>-დან</span>
          <span className="ts-underline-val">{data.sickLeaveTo}</span>
          <span>-მდე</span>
        </div>

        <div className="ts-outcomes">
          <span className="ts-label">დაავადების გამოსავალი:</span>
          <CheckItem checked={data.outcome === "recovered"} label="გამოჯანმრთელება" />
          <CheckItem checked={data.outcome === "improved"} label="გაუმჯობესება" />
          <CheckItem checked={data.outcome === "unchanged"} label="უცვლელი" />
          <CheckItem checked={data.outcome === "worsened"} label="გაუარესება" />
        </div>

        <div className="ts-transfer-row">
          <div className="ts-field">
            <span className="ts-label">მოკვდა (თარიღი):</span>
            <span className="ts-underline-val">{data.deathDate}</span>
          </div>
          <DiagBox label="გადაყვანილია სხვა დაწესებულებაში" value={data.transferredToFacility} compact />
        </div>
        <DiagBox label="სხვა (ჩაიწეროს)" value={data.otherNotes} compact />

        <div className="ts-discharge-row">
          <div className="ts-field">
            <span className="ts-label">გაწერის თარიღი და დრო:</span>
            <span>{data.dischargeDateTime || "—"}</span>
          </div>
          <div className="ts-field">
            <span className="ts-label">საწოლდღე:</span>
            <strong>{data.bedDays != null ? String(data.bedDays) : "—"}</strong>
          </div>
        </div>

        <footer className="ts-signatures">
          <div className="ts-sig-row">
            <span className="ts-label">მკურნალი ექიმი (სახელი, გვარი)</span>
            <span className="ts-sig-line">{data.attendingDoctor}</span>
            <span className="ts-label">ხელმოწერა</span>
            <span className="ts-sig-line ts-sig-short" />
          </div>
          <div className="ts-sig-row">
            <span className="ts-label">სამსახურის უფროსი (სახელი, გვარი)</span>
            <span className="ts-sig-line">{data.departmentHead}</span>
            <span className="ts-label">ხელმოწერა</span>
            <span className="ts-sig-line ts-sig-short" />
          </div>
        </footer>
      </article>
    </div>
  );
}
