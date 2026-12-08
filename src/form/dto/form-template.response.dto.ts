import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { dynamicFormFieldSchema } from './create-form.request.dto.js';

/** 카테고리 기본 문항. 폼 생성 요청의 `dynamicForm`과 같은 모양이다. */
export class FormTemplateResponseDto extends createZodDto(
  z.object({ dynamicForm: z.array(dynamicFormFieldSchema) }),
) {}
